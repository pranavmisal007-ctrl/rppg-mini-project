"use client";

import { Eye } from "lucide-react";
import { useEffect, useState } from "react";

interface LivenessBarProps {
  progress: number; // 0-100
  isLive: boolean;
}

export function LivenessBar({ progress, isLive }: LivenessBarProps) {
  const [blinked, setBlinked] = useState(false);
  
  useEffect(() => {
    if (progress > 0 && progress < 100) {
      setBlinked(true);
      const t = setTimeout(() => setBlinked(false), 300);
      return () => clearTimeout(t);
    }
  }, [progress]);

  return (
    <div className="flex flex-col gap-2 p-1">
      <div className="flex justify-between items-center text-sm font-medium">
        <span className={isLive ? "text-emerald-400" : "text-amber-400"}>
          {isLive ? "✓ LIVENESS VERIFIED" : "LIVENESS CHECK"}
        </span>
        <span className="text-slate-300">{progress}%</span>
      </div>
      <div className="relative w-full h-5 bg-slate-800 rounded-full overflow-hidden border border-slate-700">
        <div
          className={`h-full transition-all duration-300 ease-out relative ${
            isLive ? "bg-emerald-500" : "bg-amber-500"
          }`}
          style={{ width: `${progress}%` }}
        >
          {!isLive && progress > 0 && (
            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/20 to-transparent animate-shimmer" />
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 mt-2 text-xs text-slate-500">
        <Eye size={14} className={blinked ? "text-amber-400 scale-125 transition-transform" : "transition-transform"} />
        Blink and micro-motion tracking active
      </div>
    </div>
  );
}
