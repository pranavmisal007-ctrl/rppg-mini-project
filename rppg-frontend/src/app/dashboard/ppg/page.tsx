"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Heart } from "lucide-react";
import { upsertScan, newScanId } from "../../../lib/scanStore";

// Uses Render backend when deployed, falls back to localhost in dev.
// Set NEXT_PUBLIC_CONTACT_PPG_WS_URL in Vercel Environment Variables.
const ENV_WS_URL = process.env.NEXT_PUBLIC_CONTACT_PPG_WS_URL;

// On a phone, "localhost" is the phone itself, so when no env var is set and the
// page was opened via a LAN IP, point at that same host instead.
const resolveWsUrl = () => {
  if (ENV_WS_URL) return ENV_WS_URL;
  const host = window.location.hostname || "localhost";
  return `ws://${host}:8765/ws/contact-ppg`;
};

const WINDOW_MS = 10000; // rolling window of samples kept and sent
const SEND_INTERVAL_MS = 1000;
const CONNECT_TIMEOUT_MS = 60000; // Render free tier can take ~50s to wake

export default function PPGPage() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const connectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  // Refs mirror state so processFrame (a video/rAF callback) never reads a stale closure.
  const isScanningRef = useRef(false);
  const [metrics, setMetrics] = useState({ bpm: 0, hrv: 0, breathing: 0 });
  const [status, setStatus] = useState("Ready to start");
  const [torchError, setTorchError] = useState(false);

  const sampleBuffer = useRef<number[]>([]);
  const sampleTimes = useRef<number[]>([]);
  const lastSendTime = useRef(0);
  const lastVideoTime = useRef(-1);
  // Bumped by every start/stop so a stale async startScan can tell it was cancelled.
  const attemptRef = useRef(0);
  const scanIdRef = useRef("");       // record this measurement writes to
  const successesRef = useRef(0);    // consecutive-quality guard: one lucky window is not a result
  const startedAtRef = useRef(0);

  useEffect(() => {
    return () => stopScan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getAverageBrightness = (ctx: CanvasRenderingContext2D, width: number, height: number) => {
    const imageData = ctx.getImageData(0, 0, width, height).data;
    let sum = 0;
    // Use red and green channels for PPG
    for (let i = 0; i < imageData.length; i += 4) {
      sum += imageData[i] + imageData[i + 1];
    }
    // Scale to 0..1
    return sum / (imageData.length * 0.5 * 255);
  };

  const scheduleNextFrame = () => {
    const video = videoRef.current as
      | (HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number })
      | null;
    // Prefer one callback per real camera frame; fall back to rAF (deduped by currentTime).
    if (video?.requestVideoFrameCallback) {
      video.requestVideoFrameCallback(processFrame);
    } else {
      requestAnimationFrame(processFrame);
    }
  };

  const processFrame = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!isScanningRef.current || !video || !canvas) return;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    // Only take a sample when the camera delivered a new frame; otherwise rAF at 60Hz
    // would record every frame twice and distort the signal.
    if (video.readyState >= 2 && video.currentTime !== lastVideoTime.current) {
      lastVideoTime.current = video.currentTime;

      ctx.drawImage(video, 0, 0, 30, 30);
      const brightness = getAverageBrightness(ctx, 30, 30);

      const now = Date.now();
      sampleBuffer.current.push(brightness);
      sampleTimes.current.push(now);

      while (sampleTimes.current.length > 1 && now - sampleTimes.current[0] > WINDOW_MS) {
        sampleBuffer.current.shift();
        sampleTimes.current.shift();
      }

      if (now - lastSendTime.current > SEND_INTERVAL_MS && wsRef.current?.readyState === WebSocket.OPEN) {
        // Frame rate varies per phone, so report the measured rate.
        const n = sampleTimes.current.length;
        const elapsed = (sampleTimes.current[n - 1] - sampleTimes.current[0]) / 1000;
        const measuredRate = elapsed > 0 ? (n - 1) / elapsed : 30;
        wsRef.current.send(JSON.stringify({
          samples: sampleBuffer.current,
          sample_rate: measuredRate
        }));
        lastSendTime.current = now;
      }
    }

    if (isScanningRef.current) {
      scheduleNextFrame();
    }
  };

  const failScan = (message: string) => {
    stopScan(false);
    setStatus(message);
  };

  const startScan = async () => {
    if (isScanningRef.current || wsRef.current) return;
    const attempt = ++attemptRef.current;
    const isCurrent = () => attemptRef.current === attempt;
    scanIdRef.current = newScanId();
    successesRef.current = 0;
    startedAtRef.current = Date.now();
    setIsConnecting(true);
    setMetrics({ bpm: 0, hrv: 0, breathing: 0 });
    setTorchError(false);
    setStatus("Starting camera...");

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        failScan("Camera needs a secure (https) connection");
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 320 },
          height: { ideal: 240 },
          frameRate: { ideal: 30 }
        }
      });

      // The user may have pressed Cancel while the permission prompt was open.
      if (!isCurrent()) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        if (!isCurrent()) return;
      }

      try {
        const track = stream.getVideoTracks()[0];
        const capabilities = (track.getCapabilities?.() as any) || {};
        if (capabilities.torch) {
          await track.applyConstraints({ advanced: [{ torch: true }] } as any);
        } else {
          setTorchError(true);
        }
      } catch (err) {
        setTorchError(true);
      }

      // Keep the screen awake for the duration of the measurement (best effort).
      try {
        const nav = navigator as any;
        if (nav.wakeLock?.request) {
          const lock = await nav.wakeLock.request("screen");
          if (isCurrent()) wakeLockRef.current = lock;
          else lock.release().catch(() => {});
        }
      } catch {
        /* not supported or denied: ignore */
      }

      const url = resolveWsUrl();
      if (window.location.protocol === "https:" && url.startsWith("ws://")) {
        failScan("Backend URL must be wss:// on an https site");
        return;
      }

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        failScan("Invalid backend URL");
        return;
      }
      wsRef.current = ws;
      setStatus("Connecting to backend (can take up to a minute)...");

      connectTimeoutRef.current = setTimeout(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          failScan("Backend not responding. Try again in a minute.");
        }
      }, CONNECT_TIMEOUT_MS);

      ws.onopen = () => {
        if (connectTimeoutRef.current) clearTimeout(connectTimeoutRef.current);
        sampleBuffer.current = [];
        sampleTimes.current = [];
        lastSendTime.current = Date.now();
        lastVideoTime.current = -1;
        isScanningRef.current = true;
        setIsConnecting(false);
        setIsScanning(true);
        setStatus("Cover the camera and flash with your finger");
        scheduleNextFrame();
      };

      ws.onmessage = (event) => {
        let data: any;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        if (data.status === "success") {
          setMetrics({ bpm: data.bpm, hrv: data.hrv_rmssd, breathing: data.breathing_rate });
          // Save after a few good windows; the same record then updates as the reading refines.
          successesRef.current += 1;
          if (successesRef.current >= 3 && scanIdRef.current) {
            upsertScan({
              id: scanIdRef.current,
              ts: Date.now(),
              source: "contact-ppg",
              bpm: data.bpm,
              bpmRaw: data.bpm,
              inRange: true,
              hrv: data.hrv_rmssd > 0 ? data.hrv_rmssd : undefined,
              breathing: data.breathing_rate > 0 ? data.breathing_rate : undefined,
              durationS: Math.round((Date.now() - startedAtRef.current) / 1000),
            });
          }
          setStatus("Measuring...");
        } else if (data.status === "waiting") {
          setStatus("Collecting data... keep your finger still");
        } else {
          setStatus(data.message || "Error");
        }
      };

      ws.onerror = () => {
        failScan("Backend connection failed");
      };

      ws.onclose = () => {
        // Only reached for unexpected closes: stopScan detaches this handler first.
        failScan("Connection closed");
      };
    } catch (err: any) {
      console.error(err);
      if (!isCurrent()) return;
      if (err?.name === "NotAllowedError" || err?.name === "SecurityError") {
        failScan("Camera permission denied");
      } else if (err?.name === "NotFoundError" || err?.name === "OverconstrainedError") {
        failScan("No usable camera found");
      } else if (err?.name === "NotReadableError") {
        failScan("Camera is in use by another app");
      } else {
        failScan("Failed to access camera");
      }
    }
  };


  const stopScan = (resetStatus = true) => {
    attemptRef.current++;
    isScanningRef.current = false;
    setIsScanning(false);
    setIsConnecting(false);

    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      ws.close();
    }
    if (wakeLockRef.current) {
      wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
    if (resetStatus) setStatus("Stopped");
  };

  const handleButton = () => {
    if (isScanning || isConnecting) {
      stopScan();
    } else {
      startScan();
    }
  };

  const busy = isScanning || isConnecting;

  return (
    <div className="p-6 md:p-10 space-y-6 h-full flex flex-col">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-6">
        <div>
          <h1 className="text-2xl font-bold text-white mb-1">Contact PPG (HeartPy)</h1>
          <p className="text-sm text-slate-400">Place your finger over the camera and flash.</p>
        </div>
      </div>

      {torchError && (
        <div className="bg-amber-900/20 border border-amber-500/30 p-4 rounded-xl flex items-start gap-3">
          <AlertTriangle className="text-amber-500 mt-1 flex-shrink-0" size={20} />
          <div>
            <p className="text-amber-200 text-sm font-medium">Flashlight Unavailable</p>
            <p className="text-amber-400/80 text-xs mt-1">Please ensure you are in a bright room or use an external light source against your finger.</p>
          </div>
        </div>
      )}

      <div className="flex-1 w-full bg-slate-900 rounded-2xl border-2 border-slate-700/50 shadow-2xl p-6 flex flex-col items-center justify-center gap-8">
        <video ref={videoRef} className="hidden" playsInline muted />
        <canvas ref={canvasRef} width={30} height={30} className="hidden" />

        <div className="text-center space-y-2">
          <div className="text-sm font-medium text-slate-400 uppercase tracking-wider">{status}</div>
          <div className="flex items-center justify-center gap-4 text-5xl font-bold text-emerald-400">
            <Heart className={isScanning ? "animate-pulse text-rose-500" : "text-slate-600"} size={48} />
            {metrics.bpm > 0 ? metrics.bpm : "--"} <span className="text-xl text-slate-500">BPM</span>
          </div>
        </div>

        {metrics.bpm > 0 && (
          <div className="grid grid-cols-2 gap-4 w-full max-w-md">
            <div className="bg-slate-800/50 p-4 rounded-xl text-center">
              <div className="text-xs text-slate-400 uppercase mb-1">HRV (RMSSD)</div>
              <div className="text-2xl font-bold text-blue-400">{metrics.hrv}ms</div>
            </div>
            <div className="bg-slate-800/50 p-4 rounded-xl text-center">
              <div className="text-xs text-slate-400 uppercase mb-1">Breathing Rate</div>
              <div className="text-2xl font-bold text-[var(--color-accent-teal)]">{metrics.breathing}</div>
            </div>
          </div>
        )}

        <button
          onClick={handleButton}
          className={`px-8 py-4 rounded-full font-bold text-lg transition-all ${
            busy
              ? "bg-rose-500/20 text-rose-400 border border-rose-500/50 hover:bg-rose-500/30"
              : "bg-emerald-500 text-slate-900 hover:bg-emerald-400 shadow-[0_0_30px_rgba(16,185,129,0.3)]"
          }`}
        >
          {isScanning ? "Stop Measurement" : isConnecting ? "Cancel" : "Start Measurement"}
        </button>
      </div>
    </div>
  );
}
