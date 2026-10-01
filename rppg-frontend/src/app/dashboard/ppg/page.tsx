"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Heart } from "lucide-react";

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

export default function PPGPage() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  
  const [isScanning, setIsScanning] = useState(false);
  // Ref mirrors isScanning so processFrame (a rAF callback) always reads
  // the latest value without capturing a stale closure.
  const isScanningRef = useRef(false);
  useEffect(() => { isScanningRef.current = isScanning; }, [isScanning]);
  const [metrics, setMetrics] = useState({ bpm: 0, hrv: 0, breathing: 0 });
  const [status, setStatus] = useState("Ready to start");
  const [torchError, setTorchError] = useState(false);

  const sampleBuffer = useRef<number[]>([]);
  const lastSendTime = useRef(Date.now());

  useEffect(() => {
    return () => stopScan();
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

  const processFrame = () => {
    if (!isScanningRef.current || !videoRef.current || !canvasRef.current) return;
    
    const ctx = canvasRef.current.getContext("2d");
    if (!ctx) return;

    if (videoRef.current.readyState < 2) {
      if (isScanningRef.current) {
        requestAnimationFrame(processFrame);
      }
      return;
    }

    ctx.drawImage(videoRef.current, 0, 0, 30, 30);
    const brightness = getAverageBrightness(ctx, 30, 30);
    
    sampleBuffer.current.push(brightness);
    
    // Keep max ~10 seconds of data at 30fps
    if (sampleBuffer.current.length > 300) {
      sampleBuffer.current.shift();
    }

    const now = Date.now();
    // Send data to backend every 1 second
    if (now - lastSendTime.current > 1000 && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        samples: sampleBuffer.current,
        sample_rate: 30.0 
      }));
      lastSendTime.current = now;
    }

    if (isScanningRef.current) {
      requestAnimationFrame(processFrame);
    }
  };

  const startScan = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 30 }, height: { ideal: 30 } }
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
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

      const url = resolveWsUrl();
      const isInsecurePage = window.location.protocol === "https:" && url.startsWith("ws://");
      if (isInsecurePage) {
        setStatus("Backend URL must be wss:// on an https site. Set NEXT_PUBLIC_CONTACT_PPG_WS_URL.");
        stopScan(false);
        return;
      }

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch (e) {
        setStatus("Invalid backend URL");
        stopScan(false);
        return;
      }
      wsRef.current = ws;

      // Render free tier can take ~50s to wake; give up after 60s instead of hanging.
      const connectTimeout = setTimeout(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          ws.close();
          setStatus("Backend not responding. Try again in a minute.");
          stopScan(false);
        }
      }, 60000);

      ws.onclose = () => {
        clearTimeout(connectTimeout);
        if (isScanningRef.current) {
          setStatus("Connection closed");
          stopScan(false);
        }
      };

      ws.onmessage = (event) => {
        const data = JSON.parse(event.data);
        if (data.status === "success") {
          setMetrics({ bpm: data.bpm, hrv: data.hrv_rmssd, breathing: data.breathing_rate });
          setStatus("Measuring...");
        } else if (data.status === "waiting") {
          setStatus("Collecting data...");
        } else {
          setStatus(data.message || "Error");
        }
      };

      ws.onopen = () => {
        clearTimeout(connectTimeout);
        isScanningRef.current = true;
        setIsScanning(true);
        sampleBuffer.current = [];
        setStatus("Collecting data...");
        requestAnimationFrame(processFrame);
      };

      ws.onerror = () => {
        clearTimeout(connectTimeout);
        setStatus(`Backend connection failed (${url})`);
        stopScan(false);
      };

      setStatus("Connecting to backend...");
    } catch (err) {
      setStatus("Failed to access camera");
      console.error(err);
    }
  };

  const stopScan = (resetStatus = true) => {
    isScanningRef.current = false;
    setIsScanning(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onclose = null;
      ws.close();
    }
    if (resetStatus) setStatus("Stopped");
  };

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
          onClick={() => (isScanning ? stopScan() : startScan())}
          className={`px-8 py-4 rounded-full font-bold text-lg transition-all ${
            isScanning 
              ? "bg-rose-500/20 text-rose-400 border border-rose-500/50 hover:bg-rose-500/30" 
              : "bg-emerald-500 text-slate-900 hover:bg-emerald-400 shadow-[0_0_30px_rgba(16,185,129,0.3)]"
          }`}
        >
          {isScanning ? "Stop Measurement" : "Start Measurement"}
        </button>
      </div>
    </div>
  );
}
