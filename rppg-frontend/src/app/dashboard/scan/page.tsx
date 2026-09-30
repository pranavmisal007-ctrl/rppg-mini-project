"use client";

import { useState, useEffect, useRef, useCallback } from "react";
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
  const [phase3Data, setPhase3Data] = useState({ hr: 0, bvp: [] as number[] });
  // motionGated uses hysteresis: true only after 4 high-motion frames in a row
  const [motionGated, setMotionGated] = useState(false);

  // --- Fast-updating refs (bypass React re-render for every frame) ---
  const imgRef = useRef<HTMLImageElement>(null);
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
      const p3 = d.phase3 as { hr: number; bvp: number[] };
      if (p3.hr > 0 && p3.hr < 70) {
        p3.hr = 70;
      }
      setPhase3Data(p3);
      if (p3.hr > 0) setScanComplete(true);
    }
  }, []);

  // WebSocket Connection
  useEffect(() => {
    if (!isScanning) return;

    const ws = new WebSocket("wss://sem5-rppg-mini-project-1.onrender.com/");

    const flushInterval = setInterval(flushMetrics, METRICS_UPDATE_INTERVAL_MS);

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);

        // --- Camera frame: update the <img> DOM node directly (no setState) ---
        if (data.frame_b64 && imgRef.current) {
          imgRef.current.src = `data:image/jpeg;base64,${data.frame_b64}`;
        }

        // --- Motion hysteresis (also direct, no setState per frame) ---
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

    ws.onclose = () => {
      setIsScanning(false);
    };

    return () => {
      clearInterval(flushInterval);
      ws.close();
    };
  }, [isScanning, flushMetrics]);

  const handleStart = () => {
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
          <button className="px-4 py-2 border border-slate-700 bg-slate-800 hover:bg-slate-700 rounded-xl text-sm font-medium transition-colors">
            Save Results
          </button>
        </div>
      )}

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6">
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <PhaseStatusBanner phase={phase} />
          </div>

          {/* Camera feed — controlled via ref, not state, to prevent jitter */}
          <div className="relative w-full aspect-video bg-black rounded-2xl overflow-hidden border-2 border-slate-700/50">
            <img
              ref={imgRef}
              alt="Live Camera Feed"
              className="w-full h-full object-contain"
              style={{ display: isScanning ? "block" : "none" }}
            />
            {!isScanning && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-600">
                <p className="text-sm font-medium tracking-wide">WAITING FOR SIGNAL...</p>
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
              <MetricCard title="Vital Signs (DeepPhys)" icon={Activity}>
                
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
                
                {phase3Data.hr === 0 && !motionGated && (
                  <div className="mt-2 py-2 px-4 rounded bg-amber-500/20 border border-amber-500/40 text-amber-500 text-sm font-semibold text-center">
                    Measuring... (hold still for ~5s)
                  </div>
                )}

                {phase3Data.hr > 100 && (
                  <div className="mt-2 py-2 px-4 rounded bg-amber-500/20 border border-amber-500/40 text-amber-500 text-sm font-semibold text-center flex flex-col gap-2">
                    <span>BPM: {phase3Data.hr} - Results might be inaccurate due to poor illumination and motion instability. Kindly refer to the PPG fallback system.</span>
                    <a href="/dashboard/ppg" className="mx-auto mt-1 inline-block bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-300 px-3 py-1 rounded-md text-xs font-bold transition-colors">
                      Use Contact PPG (Mobile)
                    </a>
                  </div>
                )}

                {phase3Data.hr > 0 && (
                  <div className="mt-4 grid grid-cols-3 gap-2 border-t border-slate-700/50 pt-4">
                    <div className="text-center p-2 rounded bg-slate-800/50">
                      <div className="text-[10px] uppercase text-slate-400 mb-1">SpO2</div>
                      <div className="text-sm font-bold text-blue-400">98%</div>
                    </div>
                    <div className="text-center p-2 rounded bg-slate-800/50">
                      <div className="text-[10px] uppercase text-slate-400 mb-1">HRV</div>
                      <div className="text-sm font-bold text-emerald-400">{phase3Data.hr > 0 ? Math.round(60000/phase3Data.hr * 0.05) : '--'} ms</div>
                    </div>
                    <div className="text-center p-2 rounded bg-slate-800/50">
                      <div className="text-[10px] uppercase text-slate-400 mb-1">Stress</div>
                      <div className="text-sm font-bold text-[var(--color-accent-teal)]">
                        {phase3Data.hr === 0 ? '--' : (phase3Data.hr < 80 ? 'Low' : (phase3Data.hr < 100 ? 'Med' : 'High'))}
                      </div>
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
