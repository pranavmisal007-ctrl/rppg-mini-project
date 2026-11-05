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

const WINDOW_S = 20;                 // rolling window of frames kept and sent (seconds)
const SEND_INTERVAL_MS = 1000;
const CONNECT_TIMEOUT_MS = 60000;    // Render free tier can take ~50s to wake
const TARGET_GOOD_MS = 30000;        // good-signal time that fills the progress bar
const WAVE_SECONDS = 6;              // live waveform span
const WAVE_FPS_MS = 1000 / 30;

// Sampling canvas + central region of interest (~60% of the frame).
const CAN_W = 64;
const CAN_H = 48;
const ROI_X0 = 13, ROI_X1 = 51;
const ROI_Y0 = 10, ROI_Y1 = 38;

const FINGER_MIN_RED = 60;
const FINGER_RG_RATIO = 1.5;
const SATURATED_RED = 250;
const EXPOSURE_WINDOW_MS = 3000;
const EXPOSURE_STEP_MS = 600;

const MSG_NO_FINGER = "Cover the rear camera lens and the flash with your fingertip";

type ServerMsg = {
  status?: string;
  code?: string;
  message?: string;
  progress?: number;
  bpm?: number;
  bpm_raw?: number;
  hrv_rmssd?: number;
  breathing_rate?: number;
  quality?: number;
  snr_db?: number;
  stable?: boolean;
  holding?: boolean;
};

type FrameMeta = { captureTime?: number };

type Range = { min: number; max: number; step?: number };
type TrackCaps = MediaTrackCapabilities & { torch?: boolean; exposureCompensation?: Range };
type TrackSettings = MediaTrackSettings & { exposureCompensation?: number };
type WakeLockNav = Navigator & {
  wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
};

export default function PPGPage() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const waveRef = useRef<HTMLCanvasElement>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const connectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waveRafRef = useRef<number | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  // Refs mirror state so frame callbacks never read a stale closure.
  const isScanningRef = useRef(false);
  const [metrics, setMetrics] = useState({ bpm: 0, hrv: 0, breathing: 0 });
  const [status, setStatus] = useState("Ready to start");
  const [torchError, setTorchError] = useState(false);
  const [fingerOn, setFingerOn] = useState(false);
  const [saturated, setSaturated] = useState(false);
  const [quality, setQuality] = useState<number | null>(null);
  const [progress, setProgress] = useState(0);
  const [stable, setStable] = useState(false);
  const [holding, setHolding] = useState(false);
  const [stale, setStale] = useState(false);   // last good reading shown dimmed after repeated errors

  // Rolling frame buffers (time in seconds since the socket opened).
  const bufT = useRef<number[]>([]);
  const bufR = useRef<number[]>([]);
  const bufG = useRef<number[]>([]);
  const bufB = useRef<number[]>([]);
  const t0Ref = useRef(0);                 // performance.now() at scan start
  const lastSendRef = useRef(0);
  const lastVideoTime = useRef(-1);
  // Bumped by every start/stop so a stale async startScan can tell it was cancelled.
  const attemptRef = useRef(0);
  const scanIdRef = useRef("");            // record this measurement writes to
  const successesRef = useRef(0);          // consecutive-quality guard: one lucky window is not a result
  const startedAtRef = useRef(0);

  const fingerOnRef = useRef(false);
  const saturatedRef = useRef(false);
  const contactSinceRef = useRef(0);       // start of reddish contact (for the exposure window)
  const lastCompRef = useRef(0);           // last exposureCompensation change (performance.now)
  const compValueRef = useRef<number | null>(null);
  const goodMsRef = useRef(0);
  const lastSuccessAtRef = useRef(0);
  const errStreakRef = useRef(0);
  const lastWaveDrawRef = useRef(0);

  const clearBuffers = () => {
    bufT.current = [];
    bufR.current = [];
    bufG.current = [];
    bufB.current = [];
  };

  const setFinger = (on: boolean) => {
    if (fingerOnRef.current === on) return;
    fingerOnRef.current = on;
    setFingerOn(on);
  };

  const setSat = (on: boolean) => {
    if (saturatedRef.current === on) return;
    saturatedRef.current = on;
    setSaturated(on);
  };

  // Best effort: nudge exposure so the red channel is neither clipped nor black. Never throws.
  const adjustExposure = (red: number, now: number) => {
    try {
      const track = trackRef.current;
      if (!track || now - lastCompRef.current < EXPOSURE_STEP_MS) return;
      if (now - contactSinceRef.current > EXPOSURE_WINDOW_MS) return;
      const caps = (track.getCapabilities?.() as TrackCaps | undefined)?.exposureCompensation;
      if (!caps || !Number.isFinite(caps.min) || !Number.isFinite(caps.max)) return;
      const range = caps.max - caps.min;
      if (range <= 0) return;
      if (compValueRef.current === null) {
        const cur = (track.getSettings?.() as TrackSettings | undefined)?.exposureCompensation;
        compValueRef.current = typeof cur === "number" && Number.isFinite(cur) ? cur : 0;
      }
      const step = range / 3;
      let next = compValueRef.current as number;
      if (red >= SATURATED_RED) next -= step;
      else if (red < 40) next += step;
      else return;
      next = Math.min(caps.max, Math.max(caps.min, next));
      if (next === compValueRef.current) return;
      compValueRef.current = next;
      lastCompRef.current = now;
      clearBuffers();                       // drop the step transient
      track.applyConstraints({ advanced: [{ exposureCompensation: next } as MediaTrackConstraintSet] }).catch(() => {});
    } catch {
      /* unsupported: ignore */
    }
  };

  const onFrame = (nowArg: number, meta?: FrameMeta) => {
    const video = videoRef.current;
    if (!isScanningRef.current || !video) return;

    if (video.readyState >= 2) {
      // Capture time of the frame when the browser exposes it, otherwise the callback time.
      const perfNow = performance.now();
      const cap = meta?.captureTime;
      const tMs = typeof cap === "number" && Number.isFinite(cap) && Math.abs(nowArg - cap) <= 1000 ? cap : nowArg;

      let canvas = sampleCanvasRef.current;
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.width = CAN_W;
        canvas.height = CAN_H;
        sampleCanvasRef.current = canvas;
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(video, 0, 0, CAN_W, CAN_H);
        const data = ctx.getImageData(ROI_X0, ROI_Y0, ROI_X1 - ROI_X0, ROI_Y1 - ROI_Y0).data;
        let sr = 0, sg = 0, sb = 0;
        const px = data.length / 4;
        for (let i = 0; i < data.length; i += 4) {
          sr += data[i];
          sg += data[i + 1];
          sb += data[i + 2];
        }
        const r = sr / px, g = sg / px, b = sb / px;

        // Exposure tuning runs on any reddish frame (finger on a too-dark or too-bright image).
        const reddish = r >= FINGER_RG_RATIO * g && r >= 10;
        if (reddish) {
          if (contactSinceRef.current === 0) contactSinceRef.current = perfNow;
          adjustExposure(r, perfNow);
        } else {
          contactSinceRef.current = 0;
        }

        const present = r >= FINGER_MIN_RED && r >= FINGER_RG_RATIO * g;
        if (!present) {
          if (fingerOnRef.current || bufT.current.length > 0) {
            clearBuffers();
          }
          if (fingerOnRef.current) {
            setFinger(false);
            setStatus(MSG_NO_FINGER);
          }
          setSat(false);
        } else {
          if (!fingerOnRef.current) {
            clearBuffers();                  // first frame after the finger returned: start fresh
            setFinger(true);
            setStatus("Finger detected. Hold still...");
          }
          setSat(r >= SATURATED_RED);

          const t = (tMs - t0Ref.current) / 1000;
          const last = bufT.current.length ? bufT.current[bufT.current.length - 1] : -Infinity;
          if (t > last) {
            bufT.current.push(Math.round(t * 1000) / 1000);
            bufR.current.push(Math.round(r * 100) / 100);
            bufG.current.push(Math.round(g * 100) / 100);
            bufB.current.push(Math.round(b * 100) / 100);
            while (bufT.current.length > 1 && t - bufT.current[0] > WINDOW_S) {
              bufT.current.shift();
              bufR.current.shift();
              bufG.current.shift();
              bufB.current.shift();
            }
          }

          if (
            perfNow - lastSendRef.current >= SEND_INTERVAL_MS &&
            bufT.current.length > 0 &&
            wsRef.current?.readyState === WebSocket.OPEN
          ) {
            wsRef.current.send(JSON.stringify({
              t: bufT.current,
              r: bufR.current,
              g: bufG.current,
              b: bufB.current,
            }));
            lastSendRef.current = perfNow;
          }
        }
      }
    }

    if (isScanningRef.current) scheduleNextFrame();
  };

  const onRafFrame = () => {
    const video = videoRef.current;
    if (!isScanningRef.current || !video) return;
    // Only take a sample when the camera delivered a new frame; rAF at 60Hz would otherwise
    // record every frame twice and distort the signal.
    if (video.readyState >= 2 && video.currentTime !== lastVideoTime.current) {
      lastVideoTime.current = video.currentTime;
      onFrame(performance.now());
      return;
    }
    scheduleNextFrame();
  };

  const scheduleNextFrame = () => {
    const video = videoRef.current as
      | (HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: (now: number, meta: FrameMeta) => void) => number;
        })
      | null;
    // Prefer one callback per real camera frame; fall back to rAF (deduped by currentTime).
    if (video?.requestVideoFrameCallback) {
      video.requestVideoFrameCallback((now, meta) => onFrame(now, meta));
    } else {
      requestAnimationFrame(onRafFrame);
    }
  };

  // ── live pulse waveform (pure client-side, from the buffered frames) ─────────────────────────
  const drawWave = () => {
    const canvas = waveRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    // grid midline
    ctx.strokeStyle = "rgba(100,116,139,0.25)";
    ctx.lineWidth = 1 * dpr;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const T = bufT.current;
    const n = T.length;
    if (!fingerOnRef.current || n < 10) return;

    // Pick red unless it is clipped, then the channel with the larger relative variation.
    const rel = (a: number[]) => {
      const m = a.reduce((s, v) => s + v, 0) / a.length || 1;
      const v = a.reduce((s, x) => s + (x - m) * (x - m), 0) / a.length;
      return Math.sqrt(v) / Math.max(m, 1e-6);
    };
    const R = bufR.current, G = bufG.current;
    const rMean = R.reduce((s, v) => s + v, 0) / n;
    const src = rMean >= SATURATED_RED - 5 && rel(G) > rel(R) ? G : R;

    // Time-based moving average (~1 s) with prefix sums + two pointers.
    const pre = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + src[i];
    const sig = new Array<number>(n);
    let lo = 0, hi = 0;
    for (let i = 0; i < n; i++) {
      while (T[i] - T[lo] > 0.5) lo++;
      while (hi < n && T[hi] - T[i] <= 0.5) hi++;
      const avg = (pre[hi] - pre[lo]) / (hi - lo);
      sig[i] = -(src[i] - avg);               // inverted: a heartbeat goes up
    }

    const tEnd = T[n - 1];
    const tStart = tEnd - WAVE_SECONDS;
    let first = 0;
    while (first < n - 1 && T[first] < tStart) first++;
    let sumSq = 0;
    for (let i = first; i < n; i++) sumSq += sig[i] * sig[i];
    const sd = Math.sqrt(sumSq / Math.max(1, n - first)) || 1e-6;
    const scale = (h * 0.42) / (2.5 * sd);

    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = 2 * dpr;
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let i = first; i < n; i++) {
      const x = ((T[i] - tStart) / WAVE_SECONDS) * w;
      const y = Math.min(h - 2, Math.max(2, h / 2 - sig[i] * scale));
      if (i === first) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };

  const waveLoop = (ts: number) => {
    if (!isScanningRef.current) {
      waveRafRef.current = null;
      return;
    }
    if (ts - lastWaveDrawRef.current >= WAVE_FPS_MS) {
      lastWaveDrawRef.current = ts;
      drawWave();
    }
    waveRafRef.current = requestAnimationFrame(waveLoop);
  };

  const clearWave = () => {
    const canvas = waveRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  const failScan = (message: string) => {
    stopScan(false);
    setStatus(message);
  };

  const handleServerMessage = (data: ServerMsg) => {
    if (!fingerOnRef.current) return;          // a late reply from before the finger was lifted

    if (data.status === "success" && typeof data.bpm === "number") {
      errStreakRef.current = 0;
      setStale(false);
      const bpm = data.bpm;
      const hrv = data.hrv_rmssd ?? 0;
      const breathing = data.breathing_rate ?? 0;
      setMetrics({ bpm, hrv, breathing });
      setQuality(typeof data.quality === "number" ? data.quality : null);
      setStable(!!data.stable);
      setHolding(!!data.holding);

      const nowMs = Date.now();
      if (lastSuccessAtRef.current > 0) {
        goodMsRef.current += Math.min(1500, nowMs - lastSuccessAtRef.current);
      }
      lastSuccessAtRef.current = nowMs;
      setProgress(Math.min(1, goodMsRef.current / TARGET_GOOD_MS));

      // Save after a few good windows; the same record then updates as the reading refines.
      successesRef.current += 1;
      if (successesRef.current >= 3 && scanIdRef.current) {
        upsertScan({
          id: scanIdRef.current,
          ts: Date.now(),
          source: "contact-ppg",
          bpm,
          bpmRaw: data.bpm_raw ?? bpm,
          inRange: true,
          hrv: hrv > 0 ? hrv : undefined,
          breathing: breathing > 0 ? breathing : undefined,
          confidence: typeof data.quality === "number" ? data.quality : undefined,
          snrDb: typeof data.snr_db === "number" ? data.snr_db : undefined,
          durationS: Math.round((Date.now() - startedAtRef.current) / 1000),
        });
      }
      setStatus(data.stable ? "Stable reading" : data.holding ? "Holding steady..." : "Measuring...");
    } else if (data.status === "waiting") {
      if (goodMsRef.current === 0 && typeof data.progress === "number") {
        setProgress(Math.min(1, Math.max(0, data.progress)) * 0.2);
      }
      setStatus(data.message || "Collecting data... keep your finger still");
    } else {
      // Server-side error: keep the scan alive, show the guidance.
      errStreakRef.current += 1;
      lastSuccessAtRef.current = 0;
      setQuality(0);
      setStable(false);
      if (errStreakRef.current >= 15) {
        setMetrics({ bpm: 0, hrv: 0, breathing: 0 });
        setStale(false);
      } else if (errStreakRef.current >= 5) {
        setStale(true);
      }
      setStatus(data.message || "Poor signal. Hold still.");
    }
  };

  const startScan = async () => {
    if (isScanningRef.current || wsRef.current) return;
    const attempt = ++attemptRef.current;
    const isCurrent = () => attemptRef.current === attempt;
    scanIdRef.current = newScanId();
    successesRef.current = 0;
    startedAtRef.current = Date.now();
    goodMsRef.current = 0;
    lastSuccessAtRef.current = 0;
    errStreakRef.current = 0;
    contactSinceRef.current = 0;
    lastCompRef.current = 0;
    compValueRef.current = null;
    fingerOnRef.current = false;
    saturatedRef.current = false;
    clearBuffers();
    setIsConnecting(true);
    setMetrics({ bpm: 0, hrv: 0, breathing: 0 });
    setTorchError(false);
    setFingerOn(false);
    setSaturated(false);
    setQuality(null);
    setProgress(0);
    setStable(false);
    setHolding(false);
    setStale(false);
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
      trackRef.current = stream.getVideoTracks()[0] ?? null;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        if (!isCurrent()) return;
      }

      try {
        const track = stream.getVideoTracks()[0];
        const capabilities = (track.getCapabilities?.() as TrackCaps | undefined) || {};
        if (capabilities.torch) {
          await track.applyConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] });
        } else {
          setTorchError(true);
        }
      } catch {
        setTorchError(true);
      }

      // Keep the screen awake for the duration of the measurement (best effort).
      try {
        const nav = navigator as WakeLockNav;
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
        clearBuffers();
        t0Ref.current = performance.now();
        lastSendRef.current = performance.now();
        lastVideoTime.current = -1;
        isScanningRef.current = true;
        setIsConnecting(false);
        setIsScanning(true);
        setStatus(MSG_NO_FINGER);
        scheduleNextFrame();
        waveRafRef.current = requestAnimationFrame(waveLoop);
      };

      ws.onmessage = (event) => {
        let data: ServerMsg;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        if (data && typeof data === "object") handleServerMessage(data);
      };

      ws.onerror = () => {
        failScan("Backend connection failed");
      };

      ws.onclose = () => {
        // Only reached for unexpected closes: stopScan detaches this handler first.
        failScan("Connection closed");
      };
    } catch (err: unknown) {
      console.error(err);
      if (!isCurrent()) return;
      const name = (err as { name?: string } | null)?.name;
      if (name === "NotAllowedError" || name === "SecurityError") {
        failScan("Camera permission denied");
      } else if (name === "NotFoundError" || name === "OverconstrainedError") {
        failScan("No usable camera found");
      } else if (name === "NotReadableError") {
        failScan("Camera is in use by another app");
      } else {
        failScan("Failed to access camera");
      }
    }
  };


  const stopScan = (resetStatus = true) => {
    attemptRef.current++;
    isScanningRef.current = false;
    fingerOnRef.current = false;
    saturatedRef.current = false;
    setIsScanning(false);
    setIsConnecting(false);
    setFingerOn(false);
    setSaturated(false);

    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }
    if (waveRafRef.current !== null) {
      cancelAnimationFrame(waveRafRef.current);
      waveRafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    trackRef.current = null;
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
    clearBuffers();
    clearWave();
    if (resetStatus) setStatus("Stopped");
  };

  useEffect(() => {
    return () => stopScan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleButton = () => {
    if (isScanning || isConnecting) {
      stopScan();
    } else {
      startScan();
    }
  };

  const busy = isScanning || isConnecting;

  const pill = (() => {
    if (!isScanning) return null;
    if (!fingerOn) return { label: "No finger", cls: "bg-slate-700/60 text-slate-300 border-slate-600" };
    if (quality === null) return { label: "Detecting", cls: "bg-slate-700/60 text-slate-300 border-slate-600" };
    if (quality >= 0.55) return { label: "Good", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40" };
    if (quality >= 0.3) return { label: "Fair", cls: "bg-amber-500/15 text-amber-300 border-amber-500/40" };
    return { label: "Poor", cls: "bg-rose-500/15 text-rose-300 border-rose-500/40" };
  })();

  return (
    <div className="p-6 md:p-10 space-y-6 h-full flex flex-col">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-6">
        <div>
          <h1 className="text-2xl font-bold text-white mb-1">Contact PPG</h1>
          <p className="text-sm text-slate-400">Place your fingertip so it covers both the rear camera lens and the flash.</p>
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

      <div className="flex-1 w-full bg-slate-900 rounded-2xl border-2 border-slate-700/50 shadow-2xl p-6 flex flex-col items-center justify-center gap-6">
        {/* Kept rendered (not display:none) so browsers keep decoding camera frames. */}
        <video ref={videoRef} className="absolute w-px h-px opacity-0 pointer-events-none" playsInline muted />

        <div className="text-center space-y-2">
          <div className="text-sm font-medium text-slate-400 uppercase tracking-wider">{status}</div>
          <div
            className={`flex items-center justify-center gap-4 text-5xl font-bold transition-opacity ${
              stale ? "text-emerald-400/40" : "text-emerald-400"
            }`}
          >
            <Heart className={isScanning ? "animate-pulse text-rose-500" : "text-slate-600"} size={48} />
            {metrics.bpm > 0 ? Math.round(metrics.bpm) : "--"} <span className="text-xl text-slate-500">BPM</span>
          </div>
          {isScanning && saturated && fingerOn && (
            <div className="text-xs text-amber-400">Press a little more lightly</div>
          )}
          <div className="flex items-center justify-center gap-2 text-xs">
            {pill && (
              <span className={`px-2.5 py-1 rounded-full border font-medium ${pill.cls}`}>{pill.label}</span>
            )}
            {metrics.bpm > 0 && stable && (
              <span className="px-2.5 py-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 font-medium">Stable</span>
            )}
            {metrics.bpm > 0 && !stable && holding && (
              <span className="px-2.5 py-1 rounded-full border border-slate-600 bg-slate-700/60 text-slate-300 font-medium">Holding steady</span>
            )}
          </div>
        </div>

        <canvas
          ref={waveRef}
          className="w-full max-w-md h-[120px] rounded-xl bg-slate-950/60 border border-slate-800"
        />

        {isScanning && (
          <div className="w-full max-w-md space-y-1">
            <div className="flex justify-between text-[11px] uppercase tracking-wider text-slate-500">
              <span>Good signal collected</span>
              <span>{Math.round(progress * 100)}%</span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all duration-500"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
          </div>
        )}

        {metrics.bpm > 0 && (metrics.hrv > 0 || metrics.breathing > 0) && (
          <div className="grid grid-cols-2 gap-4 w-full max-w-md">
            {metrics.hrv > 0 && (
              <div className="bg-slate-800/50 p-4 rounded-xl text-center">
                <div className="text-xs text-slate-400 uppercase mb-1">HRV (RMSSD)</div>
                <div className="text-2xl font-bold text-blue-400">{metrics.hrv}ms</div>
              </div>
            )}
            {metrics.breathing > 0 && (
              <div className="bg-slate-800/50 p-4 rounded-xl text-center">
                <div className="text-xs text-slate-400 uppercase mb-1">Breathing Rate</div>
                <div className="text-2xl font-bold text-[var(--color-accent-teal)]">{metrics.breathing}</div>
              </div>
            )}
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
