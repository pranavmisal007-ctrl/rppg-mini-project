"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { upsertScan, newScanId } from "../../../lib/scanStore";
import { CameraFeed } from "../../../components/CameraFeed";
import { MetricCard } from "../../../components/MetricCard";
import { LivenessBar } from "../../../components/LivenessBar";
import { MetricBar } from "../../../components/MetricBar";
import { ConfidenceTrend } from "../../../components/ConfidenceTrend";
import { FallbackWarning } from "../../../components/FallbackWarning";
import { PhaseStatusBanner } from "../../../components/PhaseStatusBanner";
import { ShieldCheck, Layers, Play, Square, CheckCircle, Activity } from "lucide-react";

// ── How often to push WebSocket data into React state ──
const METRICS_UPDATE_INTERVAL_MS = 800;

// The browser captures its own camera and streams frames to the analysis server, so this works
// wherever the backend is deployed. Set NEXT_PUBLIC_SCAN_WS_URL (wss://<backend>/ws/scan) in Vercel.
const ENV_SCAN_WS_URL = process.env.NEXT_PUBLIC_SCAN_WS_URL;
const resolveScanUrl = () =>
  ENV_SCAN_WS_URL || `ws://${window.location.hostname || "localhost"}:8765/ws/scan`;

const FRAME_WIDTH = 640;          // frames are downscaled before upload (the server detects at 320px)
const JPEG_QUALITY = 0.95;
const MAX_SEND_FPS = 30;          // upper bound only; the in-flight limit below is what really paces uploads
const SEND_GAP_TOLERANCE = 0.85;  // camera frame spacing jitters: without slack a 30 fps camera aliases down to 15 fps
const MAX_IN_FLIGHT = 2;          // pipelining: the next frame is encoded and sent while the server works on the previous one
const CONNECT_TIMEOUT_MS = 60000; // a sleeping free-tier backend can take ~50 s to wake

export default function SimulatedScanPage() {
  const [isScanning, setIsScanning] = useState(false);

  // --- Slow-updating state (React-controlled, max once per 800ms) ---
  const [phase, setPhase] = useState(1);
  const [livenessProgress, setLivenessProgress] = useState(0);
  const [metrics, setMetrics] = useState({
    lighting: { score: 0, mean_lum: 0, std_lum: 0 },
    motion: { score: 0, diff_px: 0, label: "Still" },
    quality: { score: 0, sharpness: 0, label: "Blurry" },
    confidence: 0,
    hist_conf: [] as number[],
  });
  const [fallbackMode, setFallbackMode] = useState(false);
  const [scanComplete, setScanComplete] = useState(false);
  const [faceDetected, setFaceDetected] = useState(false);
  const [phase3Data, setPhase3Data] = useState({ hr: 0, hr_raw: 0, in_range: true, bvp: [] as number[] });
  const [p3Metrics, setP3Metrics] = useState<{ confidence: number; snr_db: number; real_fps: number; method: string; window_s: number } | null>(null);
  // motionGated uses hysteresis: true only after 4 high-motion frames in a row
  const [motionGated, setMotionGated] = useState(false);

  // --- Fast-updating refs (bypass React re-render for every frame) ---
  const videoRef = useRef<HTMLVideoElement>(null);
  const scanIdRef = useRef("");        // id of the record this scan writes to
  const startedAtRef = useRef(0);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const [scanError, setScanError] = useState("");
  const [connecting, setConnecting] = useState(false);
  const lastMetricsUpdate = useRef(0);
  const latestData = useRef<Record<string, unknown>>({});
  const motionHighCount = useRef(0);   // consecutive high-motion frames
  const motionLowCount  = useRef(0);   // consecutive low-motion frames

  // Flusher: pushes buffered latestData into React state at a capped rate
  const flushMetrics = useCallback(() => {
    const d = latestData.current;
    if (!d || Object.keys(d).length === 0) return;

    const now = performance.now();
    if (now - lastMetricsUpdate.current < METRICS_UPDATE_INTERVAL_MS) return;
    lastMetricsUpdate.current = now;

    if (d.phase !== undefined) setPhase(d.phase as number);
    if (d.liveness_progress !== undefined) setLivenessProgress(d.liveness_progress as number);
    if (d.face_detected !== undefined) setFaceDetected(d.face_detected as boolean);

    if (d.phase2) {
      const p2 = d.phase2 as typeof metrics & { fallback_mode: boolean };
      setMetrics(p2);
      setFallbackMode(p2.fallback_mode);
    }
    if (d.phase3) {
      // The backend holds `hr` inside the configured 70-100 BPM limits and reports the
      // unclamped estimate as `hr_raw` (in_range=false means the true pulse is outside them).
      const p3 = d.phase3 as { hr: number; hr_raw: number; in_range: boolean; bvp: number[] };
      setPhase3Data(p3);
      if (d.phase3_metrics) setP3Metrics(d.phase3_metrics as NonNullable<typeof p3Metrics>);
      if (p3.hr > 0) setScanComplete(true);
    }
  }, []);

  // Save the measured result to this browser. The same record is updated in place while the
  // reading refines, so closing the tab mid-scan still keeps the latest real value.
  useEffect(() => {
    if (!isScanning || !scanIdRef.current || phase3Data.hr_raw <= 0) return;
    upsertScan({
      id: scanIdRef.current,
      ts: Date.now(),
      source: "face",
      bpm: phase3Data.hr,
      bpmRaw: phase3Data.hr_raw,
      inRange: phase3Data.in_range,
      confidence: p3Metrics?.confidence,
      snrDb: p3Metrics?.snr_db,
      durationS: Math.round((Date.now() - startedAtRef.current) / 1000),
    });
  }, [isScanning, phase3Data, p3Metrics]);

  // Camera capture + analysis-server connection
  useEffect(() => {
    if (!isScanning) return;

    let cancelled = false;
    let stream: MediaStream | null = null;
    let ws: WebSocket | null = null;
    let inFlight = 0;                  // frames sent but not yet answered
    let lastSend = 0;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    const capture = document.createElement("canvas");
    const flushInterval = setInterval(flushMetrics, METRICS_UPDATE_INTERVAL_MS);

    const fail = (message: string) => {
      if (cancelled) return;
      setScanError(message);
      setIsScanning(false);
    };

    const drawOverlay = (data: { rois?: number[][][]; bbox?: number[] }) => {
      const canvas = overlayRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (data.bbox) {
        const [x1, y1, x2, y2] = data.bbox;
        ctx.strokeStyle = "rgba(0,220,60,0.9)";
        ctx.lineWidth = 2;
        ctx.strokeRect(x1 * canvas.width, y1 * canvas.height, (x2 - x1) * canvas.width, (y2 - y1) * canvas.height);
      }
      (data.rois ?? []).forEach((poly, n) => {
        if (poly.length < 3) return;
        ctx.beginPath();
        poly.forEach(([x, y], k) => (k === 0 ? ctx.moveTo(x * canvas.width, y * canvas.height) : ctx.lineTo(x * canvas.width, y * canvas.height)));
        ctx.closePath();
        ctx.fillStyle = n === 0 ? "rgba(255,140,30,0.30)" : "rgba(60,80,255,0.30)";
        ctx.fill();
        ctx.strokeStyle = n === 0 ? "rgba(255,160,50,0.9)" : "rgba(100,100,255,0.9)";
        ctx.stroke();
      });
    };

    // Grab one frame, stamp it with its capture time, upload it. The next frame is only taken once
    // the server has answered, so a slow server lowers the frame rate instead of building a backlog.
    const scheduleNext = () => {
      const video = videoRef.current as
        | (HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { captureTime?: number }) => void) => number })
        | null;
      if (cancelled || !video) return;
      if (video.requestVideoFrameCallback) {
        video.requestVideoFrameCallback((now, meta) => sendFrame(meta?.captureTime ?? now));
      } else {
        setTimeout(() => sendFrame(performance.now()), 30);
      }
    };

    const diag = { cam: 0, sent: 0, replies: 0, encMs: 0, t0: performance.now() };
    const sendFrame = (captureMs: number) => {
      diag.cam += 1;
      const dt = performance.now() - diag.t0;
      if (dt >= 5000) {
        const fps = stream?.getVideoTracks()[0]?.getSettings().frameRate;
        console.log(`[diag] camera ${(diag.cam * 1000 / dt).toFixed(1)} fps (track says ${fps}), sent ${(diag.sent * 1000 / dt).toFixed(1)}/s, ` +
          `replies ${(diag.replies * 1000 / dt).toFixed(1)}/s, encode ${(diag.encMs / Math.max(1, diag.sent)).toFixed(0)} ms/frame`);
        diag.cam = diag.sent = diag.replies = 0; diag.encMs = 0; diag.t0 = performance.now();
      }
      const video = videoRef.current;
      if (cancelled || !video || !ws || ws.readyState !== WebSocket.OPEN) return;
      scheduleNext();   // one self-perpetuating chain: replies from the server never start another
      if (inFlight > 0 && captureMs - lastSend > 5000) inFlight = 0;   // watchdog: a lost reply must not stall us
      if (inFlight >= MAX_IN_FLIGHT || video.readyState < 2 || captureMs - lastSend < (1000 / MAX_SEND_FPS) * SEND_GAP_TOLERANCE) return;
      lastSend = captureMs;
      inFlight += 1;
      diag.sent += 1;
      const encStart = performance.now();

      const width = FRAME_WIDTH;
      const height = Math.round((video.videoHeight / video.videoWidth) * width) || 360;
      capture.width = width;
      capture.height = height;
      capture.getContext("2d")?.drawImage(video, 0, 0, width, height);
      capture.toBlob(async (blob) => {
        if (cancelled || !blob || !ws || ws.readyState !== WebSocket.OPEN) {
          inFlight = Math.max(0, inFlight - 1);
          return;
        }
        diag.encMs += performance.now() - encStart;
        const jpeg = new Uint8Array(await blob.arrayBuffer());
        const packet = new Uint8Array(8 + jpeg.length);
        new DataView(packet.buffer).setFloat64(0, captureMs / 1000, true);   // seconds, little-endian
        packet.set(jpeg, 8);
        ws.send(packet);
      }, "image/jpeg", JPEG_QUALITY);
    };

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          fail("Camera access needs a secure (https) connection.");
          return;
        }
        const scanUrl = resolveScanUrl();
        if (window.location.protocol === "https:" && scanUrl.startsWith("ws://")) {
          fail("The analysis server URL must start with wss:// on an https site (set NEXT_PUBLIC_SCAN_WS_URL).");
          return;
        }
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        // Auto-exposure / auto white-balance "hunting" is the biggest single source of fake pulse-band
        // noise on a webcam. Let it settle for a moment, then freeze it where it landed (when the
        // camera exposes manual controls to the browser).
        setTimeout(async () => {
          try {
            const track = stream?.getVideoTracks()[0];
            if (!track || cancelled) return;
            const caps = (track.getCapabilities?.() ?? {}) as Record<string, any>;
            const cur = track.getSettings() as Record<string, any>;
            const lock: Record<string, unknown> = {};
            if (caps.exposureMode?.includes?.("manual") && cur.exposureTime) {
              lock.exposureMode = "manual";
              lock.exposureTime = cur.exposureTime;
            }
            if (caps.whiteBalanceMode?.includes?.("manual") && cur.colorTemperature) {
              lock.whiteBalanceMode = "manual";
              lock.colorTemperature = cur.colorTemperature;
            }
            if (Object.keys(lock).length) await track.applyConstraints({ advanced: [lock] } as MediaTrackConstraints);
            console.log("[diag] camera auto-controls locked:", lock, "supported:", { exposure: caps.exposureMode, wb: caps.whiteBalanceMode });
          } catch (err) {
            console.log("[diag] could not lock camera exposure:", err);
          }
        }, 3000);

        setConnecting(true);
        ws = new WebSocket(scanUrl);
        ws.binaryType = "arraybuffer";

        connectTimer = setTimeout(() => {
          if (ws && ws.readyState !== WebSocket.OPEN) fail("The analysis server is not responding. Try again in a minute.");
        }, CONNECT_TIMEOUT_MS);

        ws.onopen = () => {
          if (connectTimer) clearTimeout(connectTimer);
          setConnecting(false);
          scheduleNext();
        };

        ws.onmessage = (event) => {
          diag.replies += 1;
          inFlight = Math.max(0, inFlight - 1);
          try {
            const data = JSON.parse(event.data);
            if (data.error) {
              fail(data.message || "The analysis server rejected the connection.");
              return;
            }
            if (data.skipped) return;

            drawOverlay(data);

            // --- Motion hysteresis (direct, no setState per frame) ---
            if (data.phase2) {
              const diffPx: number = data.phase2.motion?.diff_px ?? 0;
              if (diffPx > 3.5) {
                motionHighCount.current += 1;
                motionLowCount.current = 0;
                if (motionHighCount.current >= 4) setMotionGated(true);
              } else {
                motionLowCount.current += 1;
                motionHighCount.current = 0;
                if (motionLowCount.current >= 8) setMotionGated(false); // slower to clear
              }
            }

            // Buffer latest data for the throttled flush
            latestData.current = data;
          } catch (e) {
            console.error("Failed to parse websocket message", e);
          }
        };

        ws.onerror = () => fail("Could not reach the analysis server.");
        ws.onclose = () => {
          if (connectTimer) clearTimeout(connectTimer);
          if (!cancelled) setIsScanning(false);
        };
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name === "NotAllowedError" || name === "SecurityError") fail("Camera permission was denied.");
        else if (name === "NotFoundError" || name === "OverconstrainedError") fail("No camera was found.");
        else if (name === "NotReadableError") fail("The camera is being used by another app.");
        else fail("Could not start the camera.");
        console.error(err);
      }
    })();

    return () => {
      cancelled = true;
      clearInterval(flushInterval);
      if (connectTimer) clearTimeout(connectTimer);
      if (ws) {
        ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
        ws.close();
      }
      stream?.getTracks().forEach((t) => t.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
      const canvas = overlayRef.current;
      canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      setConnecting(false);
    };
  }, [isScanning, flushMetrics]);

  const handleStart = () => {
    setScanError("");
    scanIdRef.current = newScanId();
    startedAtRef.current = Date.now();
    setPhase3Data({ hr: 0, hr_raw: 0, in_range: true, bvp: [] });
    setP3Metrics(null);
    setPhase(1);
    setLivenessProgress(0);
    setScanComplete(false);
    setMetrics({
      lighting: { score: 0, mean_lum: 0, std_lum: 0 },
      motion: { score: 0, diff_px: 0, label: "Still" },
      quality: { score: 0, sharpness: 0, label: "Blurry" },
      confidence: 0,
      hist_conf: [],
    });
    setFallbackMode(false);
    setMotionGated(false);
    motionHighCount.current = 0;
    motionLowCount.current = 0;
    latestData.current = {};
    lastMetricsUpdate.current = 0;
    setIsScanning(true);
  };

  const handleStop = () => {
    setIsScanning(false);
  };

  return (
    <div className="p-6 md:p-10 space-y-6 animate-slide-up h-full flex flex-col">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-6">
        <div>
          <h1 className="text-2xl font-bold text-white mb-1">Live rPPG Scan</h1>
          <p className="text-sm text-slate-400">Initiate a live vital sign extraction session (Powered by rPPG-Toolbox).</p>
        </div>
        
        <div className="flex items-center gap-3">
          {!isScanning ? (
            <button 
              onClick={handleStart}
              className="flex items-center gap-2 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold py-2 px-6 rounded-xl transition-colors shadow-lg shadow-emerald-500/20"
            >
              <Play size={18} fill="currentColor" /> {scanComplete ? "Restart Scan" : "Start Scan"}
            </button>
          ) : (
            <button 
              onClick={handleStop}
              className="flex items-center gap-2 bg-rose-500 hover:bg-rose-600 text-white font-bold py-2 px-6 rounded-xl transition-colors shadow-lg shadow-rose-500/20"
            >
              <Square size={18} fill="currentColor" /> Stop Scan
            </button>
          )}
        </div>
      </div>

      {scanComplete && (
        <div className="bg-emerald-500/10 border border-emerald-500/20 p-5 rounded-2xl flex items-center justify-between mb-2">
          <div className="flex items-center gap-4">
            <CheckCircle className="text-emerald-500" size={32} />
            <div>
              <h3 className="text-emerald-400 font-bold text-lg">Heart Rate Extracted</h3>
              <p className="text-slate-300 text-sm">Your resting heart rate is: <strong>{phase3Data.hr > 0 ? `${phase3Data.hr} BPM` : "Calculating..."}</strong></p>
            </div>
          </div>
          <Link href="/dashboard/reports" className="px-4 py-2 border border-slate-700 bg-slate-800 hover:bg-slate-700 rounded-xl text-sm font-medium transition-colors">
            Saved to this browser · View report
          </Link>
        </div>
      )}

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6">
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <PhaseStatusBanner phase={phase} />
          </div>

          {/* Live camera (mirrored) with the skin regions the server measures drawn on top */}
          <div className="relative w-full aspect-[4/3] bg-black rounded-2xl overflow-hidden border-2 border-slate-700/50">
            <div className="absolute inset-0" style={{ transform: "scaleX(-1)", display: isScanning ? "block" : "none" }}>
              <video ref={videoRef} className="absolute inset-0 w-full h-full object-fill" playsInline muted />
              <canvas ref={overlayRef} width={640} height={480} className="absolute inset-0 w-full h-full" />
            </div>
            {!isScanning && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-600 px-6 text-center gap-2">
                <p className="text-sm font-medium tracking-wide">{scanError ? "SCAN STOPPED" : "WAITING FOR SIGNAL..."}</p>
                {scanError && <p className="text-sm text-rose-400">{scanError}</p>}
              </div>
            )}
            {isScanning && connecting && (
              <div className="absolute inset-x-0 bottom-0 bg-black/70 text-slate-300 text-xs text-center py-2">
                Connecting to the analysis server (the first connection can take up to a minute)...
              </div>
            )}
          </div>


          <FallbackWarning show={fallbackMode} />
        </div>

        <div className="flex flex-col h-full overflow-y-auto pr-2">
          {/* Phase 1 Metrics */}
          <MetricCard title="Human Presence Mapping" icon={ShieldCheck}>
            <LivenessBar 
              progress={livenessProgress} 
              isLive={phase === 2 || scanComplete} 
            />
          </MetricCard>

          {/* Phase 2 Metrics */}
          {(phase >= 2) && (
            <div className="animate-slide-up">
              <MetricCard title="Signal Assessment" icon={Layers}>
                <MetricBar 
                  label="Illumination" 
                  value={metrics.lighting.score} 
                  sublabel={`Lum ${metrics.lighting.mean_lum.toFixed(0)} · Var ${metrics.lighting.std_lum.toFixed(0)}`}
                />
                <div className="h-4" />
                <MetricBar 
                  label="Motion Stability" 
                  value={metrics.motion.score} 
                  sublabel={`Δpx ${metrics.motion.diff_px.toFixed(1)} · ${metrics.motion.label}`}
                />
                <div className="h-4" />
                <MetricBar 
                  label="Image Quality" 
                  value={metrics.quality.score} 
                  sublabel={`Sharpness ${metrics.quality.sharpness.toFixed(0)} · ${metrics.quality.label}`}
                />
                
                <div className="mt-6 pt-6 border-t border-slate-700/50">
                  <MetricBar 
                    label="Signal Confidence" 
                    value={metrics.confidence} 
                    threshold={45}
                  />
                  <ConfidenceTrend 
                    history={metrics.hist_conf} 
                    currentScore={metrics.confidence} 
                  />
                </div>
              </MetricCard>
            </div>
          )}

          {/* Phase 3 Metrics */}
          {(phase >= 3 || scanComplete) && (
            <div className="animate-slide-up mt-4">
              <MetricCard title="Vital Signs" icon={Activity}>
                
                {motionGated ? (
                  <div className="py-3 px-4 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-400 text-sm font-semibold text-center flex items-center justify-center gap-2">
                    <span>⚡</span> Motion Detected — Hold Still
                  </div>
                ) : (
                  <MetricBar 
                    label="Heart Rate" 
                    value={Math.min(100, (phase3Data.hr / 150) * 100)} 
                    sublabel={`${phase3Data.hr > 0 ? phase3Data.hr : '...'} BPM`}
                    threshold={0}
                  />
                )}
                
                {p3Metrics && phase3Data.hr === 0 && (
                  <div className="mt-2 text-xs text-slate-400 text-center">
                    {{
                      warming_up: `Collecting data: ${p3Metrics.window_s}s of ~10s`,
                      motion: "Too much head/face motion. Hold still.",
                      low_fps: `Camera frame rate too low (${p3Metrics.real_fps} fps)`,
                      no_signal: "No usable skin signal. Improve lighting.",
                    }[p3Metrics.method] ?? `Signal too weak to trust yet (confidence ${p3Metrics.confidence}, ${p3Metrics.real_fps} fps)`}
                  </div>
                )}

                {phase3Data.hr === 0 && !motionGated && (
                  <div className="mt-2 py-2 px-4 rounded bg-amber-500/20 border border-amber-500/40 text-amber-500 text-sm font-semibold text-center">
                    Measuring... (face the camera and hold still for ~15s)
                  </div>
                )}

                {phase3Data.hr > 0 && !phase3Data.in_range && (
                  <div className="mt-2 py-2 px-4 rounded bg-amber-500/20 border border-amber-500/40 text-amber-500 text-sm font-semibold text-center flex flex-col gap-2">
                    <span>Measured {phase3Data.hr_raw} BPM, outside the expected 70-100 BPM range (showing {phase3Data.hr}). Results might be inaccurate due to poor illumination and motion instability. Kindly refer to the PPG fallback system.</span>
                    <a href="/dashboard/ppg" className="mx-auto mt-1 inline-block bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-300 px-3 py-1 rounded-md text-xs font-bold transition-colors">
                      Use Contact PPG (Mobile)
                    </a>
                  </div>
                )}

                {phase3Data.hr > 0 && p3Metrics && (
                  <div className="mt-4 grid grid-cols-3 gap-2 border-t border-slate-700/50 pt-4">
                    <div className="text-center p-2 rounded bg-slate-800/50">
                      <div className="text-[10px] uppercase text-slate-400 mb-1">Confidence</div>
                      <div className="text-sm font-bold text-emerald-400">{Math.round(p3Metrics.confidence * 100)}%</div>
                    </div>
                    <div className="text-center p-2 rounded bg-slate-800/50">
                      <div className="text-[10px] uppercase text-slate-400 mb-1">Pulse SNR</div>
                      <div className="text-sm font-bold text-blue-400">{p3Metrics.snr_db.toFixed(1)} dB</div>
                    </div>
                    <div className="text-center p-2 rounded bg-slate-800/50">
                      <div className="text-[10px] uppercase text-slate-400 mb-1">Camera</div>
                      <div className="text-sm font-bold text-[var(--color-accent-teal)]">{p3Metrics.real_fps.toFixed(0)} fps</div>
                    </div>
                  </div>
                )}

                {phase3Data.bvp && phase3Data.bvp.length > 0 && (
                  <div className="mt-4 pt-4 border-t border-slate-700/50">
                    <div className="flex justify-between items-center mb-2">
                      <span className="text-xs font-semibold text-slate-400 uppercase">BVP Signal Waveform</span>
                    </div>
                    <div className="h-16 w-full bg-slate-900/50 rounded-lg overflow-hidden flex items-end px-1">
                      <svg className="w-full h-full" preserveAspectRatio="none" viewBox={`0 0 ${phase3Data.bvp.length} 100`}>
                        <polyline 
                          points={phase3Data.bvp.map((val, i) => {
                            const max = Math.max(...phase3Data.bvp);
                            const min = Math.min(...phase3Data.bvp);
                            const range = (max - min) || 1;
                            const normalized = ((val - min) / range) * 80 + 10;
                            return `${i},${100 - normalized}`;
                          }).join(' ')}
                          fill="none" 
                          stroke="rgb(59, 130, 246)"
                          strokeWidth="2"
                          vectorEffect="non-scaling-stroke"
                        />
                      </svg>
                    </div>
                  </div>
                )}
              </MetricCard>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
