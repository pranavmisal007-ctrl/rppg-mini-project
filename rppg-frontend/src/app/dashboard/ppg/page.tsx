"use client";

import { AlertTriangle, Smartphone } from "lucide-react";

export default function PPGPage() {
  return (
    <div className="p-6 md:p-10 space-y-6 h-full flex flex-col">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-6">
        <div>
          <h1 className="text-2xl font-bold text-white mb-1">Contact PPG (Fallback System)</h1>
          <p className="text-sm text-slate-400">Directly measure pulse by placing your finger over the camera and flash.</p>
        </div>
      </div>
      
      <div className="bg-amber-900/20 border border-amber-500/30 p-4 rounded-xl flex items-start gap-3">
        <Smartphone className="text-amber-500 mt-1 flex-shrink-0" size={20} />
        <div>
          <p className="text-amber-200 text-sm font-medium">Mobile Device Recommended</p>
          <p className="text-amber-400/80 text-xs mt-1">This feature is designed for mobile devices. It turns on the flash and measures blood flow through your fingertip. Please allow camera permissions.</p>
        </div>
      </div>

      <div className="flex-1 w-full bg-black rounded-2xl overflow-hidden border-2 border-slate-700/50 shadow-2xl relative min-h-[600px]">
        <iframe 
          src="/ppg-fallback/index.html" 
          className="w-full h-full absolute inset-0 border-0"
          allow="camera"
          title="Contact PPG Monitor"
        ></iframe>
      </div>
    </div>
  );
}
