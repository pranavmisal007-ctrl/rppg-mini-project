interface StatBadgeProps {
  fps: number;
  status: "connecting" | "connected" | "disconnected" | "error";
}

export function StatBadge({ fps, status }: StatBadgeProps) {
  let fpsColor = "text-red-400 border-red-400/30 bg-red-400/10";
  if (fps >= 25) fpsColor = "text-emerald-400 border-emerald-400/30 bg-emerald-400/10";
  else if (fps >= 15) fpsColor = "text-yellow-400 border-yellow-400/30 bg-yellow-400/10";

  let statusText = "Connecting...";
  let statusColor = "bg-slate-400";
  let ping = true;

  if (status === "connected") {
    statusText = "Live";
    statusColor = "bg-emerald-500";
  } else if (status === "disconnected") {
    statusText = "Disconnected";
    statusColor = "bg-red-500";
    ping = false;
  } else if (status === "error") {
    statusText = "Error";
    statusColor = "bg-red-500";
    ping = false;
  }

  return (
    <div className="flex gap-3">
      <div className={`px-3 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 ${fpsColor}`}>
        FPS: {fps.toFixed(1)}
      </div>
      <div className="px-3 py-1 rounded-full text-xs font-medium border border-slate-700 bg-slate-800 flex items-center gap-2">
        <div className="relative flex h-2 w-2">
          {ping && <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${statusColor}`}></span>}
          <span className={`relative inline-flex rounded-full h-2 w-2 ${statusColor}`}></span>
        </div>
        {statusText}
      </div>
    </div>
  );
}
