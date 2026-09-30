"use client";

import { Info, X } from "lucide-react";
import { useState } from "react";

export function InfoPanel() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="fixed bottom-6 right-6 p-3 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-full shadow-lg border border-slate-700 transition-colors z-40"
      >
        <Info size={24} />
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setOpen(false)} />
          <div className="relative w-full max-w-md h-full bg-slate-900 border-l border-slate-700 shadow-2xl p-6 overflow-y-auto animate-slide-up flex flex-col">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-lg font-bold tracking-wide">About rPPG Monitor</h2>
              <button onClick={() => setOpen(false)} className="text-slate-400 hover:text-white">
                <X size={24} />
              </button>
            </div>
            
            <div className="space-y-6 text-sm text-slate-300">
              <section>
                <h3 className="text-emerald-400 font-semibold mb-2">How it Works</h3>
                <p>
                  Remote Photoplethysmography (rPPG) detects micro-color changes in your face caused by blood flow, allowing for entirely contactless heart rate monitoring.
                </p>
              </section>

              <section>
                <h3 className="text-[var(--color-accent-teal)] font-semibold mb-2">Phase 1: Presence & Mapping</h3>
                <p>
                  The system uses MediaPipe to construct a 468-point 3D mesh of your face. It isolates the forehead and cheeks (where capillaries are densest). A Liveness Check ensures there is a real human via blink detection and micro-motion tracking.
                </p>
              </section>

              <section>
                <h3 className="text-emerald-400 font-semibold mb-2">Phase 2: Signal Assessment</h3>
                <p className="mb-2">
                  Once your face is locked in, the system checks if the environment is suitable for rPPG:
                </p>
                <ul className="list-disc pl-5 space-y-1 text-slate-400">
                  <li><strong>Illumination:</strong> Ideal luma is between 90-190.</li>
                  <li><strong>Motion:</strong> Head movement introduces artifacts. Less than 2px mean difference is ideal.</li>
                  <li><strong>Quality:</strong> Laplacian variance checks for camera focus/sharpness.</li>
                </ul>
              </section>

              <section className="bg-slate-800 p-4 rounded-xl mt-4">
                <p className="text-xs text-slate-400 italic">
                  Note: If the overall Signal Confidence drops below 45%, the system will recommend falling back to contact PPG mode.
                </p>
              </section>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
