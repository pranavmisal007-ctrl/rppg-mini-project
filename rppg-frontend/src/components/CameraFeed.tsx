import { User } from "lucide-react";

interface CameraFeedProps {
  frameB64?: string;
  faceDetected: boolean;
  phase: number;
  confidence?: number;
  fallbackMode?: boolean;
}

export function CameraFeed({ frameB64, faceDetected, phase, confidence, fallbackMode }: CameraFeedProps) {
  let borderColor = "border-slate-700/50";
  let shadow = "";

  if (phase === 2) {
    if (fallbackMode) {
      borderColor = "border-red-500";
      shadow = "shadow-[0_0_20px_rgba(239,68,68,0.2)]";
    } else if (confidence && confidence >= 70) {
      borderColor = "border-emerald-500/80";
      shadow = "shadow-[0_0_20px_rgba(16,185,129,0.15)]";
    } else if (confidence && confidence >= 45) {
      borderColor = "border-yellow-400/80";
      shadow = "shadow-[0_0_20px_rgba(251,191,36,0.1)]";
    }
  } else if (phase === 1 && faceDetected) {
    borderColor = "border-[var(--color-accent-teal)]/50";
  }

  return (
    <div className={`relative w-full aspect-video bg-black rounded-2xl overflow-hidden border-2 transition-all duration-500 ${borderColor} ${shadow}`}>
      {frameB64 ? (
        <img
          src={`data:image/jpeg;base64,${frameB64}`}
          alt="Live Camera Feed"
          className="w-full h-full object-contain"
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-600">
          <User size={64} className="mb-4 opacity-20" />
          <p className="text-sm font-medium tracking-wide">WAITING FOR SIGNAL...</p>
        </div>
      )}

      {!faceDetected && frameB64 && (
        <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center backdrop-blur-sm transition-all">
          <div className="w-48 h-64 border-2 border-dashed border-slate-400/50 rounded-[40%] flex items-center justify-center">
            <span className="text-sm text-slate-300 font-medium tracking-wide bg-black/50 px-3 py-1 rounded-full">
              Position face here
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
