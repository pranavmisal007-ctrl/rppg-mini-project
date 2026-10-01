import { AlertTriangle } from "lucide-react";

interface FallbackWarningProps {
  show: boolean;
}

export function FallbackWarning({ show }: FallbackWarningProps) {
  if (!show) return null;

  return (
    <div className="animate-slide-up mt-6 bg-red-950/80 border-l-4 border-red-500 p-4 rounded-r-xl shadow-lg flex items-start gap-4">
      <AlertTriangle className="text-red-500 animate-pulse mt-0.5" size={24} />
      <div>
        <h3 className="text-red-400 font-bold tracking-wide">⚠ LOW SIGNAL CONFIDENCE</h3>
        <p className="text-sm text-red-200 mt-1">
          Switching to flashlight-assisted contact PPG mode. Please place your finger over the rear camera lens and flash.
        </p>
        <div className="mt-3">
          <a href="/dashboard/ppg" className="inline-block bg-red-500/20 hover:bg-red-500/30 border border-red-500/50 text-red-200 px-4 py-2 rounded-lg text-sm font-semibold transition-colors">
            Go to Contact PPG Fallback
          </a>
        </div>
      </div>
    </div>
  );
}
