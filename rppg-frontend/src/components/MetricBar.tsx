interface MetricBarProps {
  label: string;
  value: number; // 0-100
  sublabel?: string;
  threshold?: number;
}

export function MetricBar({ label, value, sublabel, threshold }: MetricBarProps) {
  let bgColor = "bg-red-500";
  if (value >= 70) bgColor = "bg-emerald-500";
  else if (value >= 45) bgColor = "bg-yellow-400";

  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between items-end">
        <span className="text-sm font-medium text-slate-200">{label}</span>
        <span className="text-sm font-bold text-slate-100">{value.toFixed(1)}%</span>
      </div>
      <div className="relative w-full h-3 bg-slate-800 rounded-full overflow-hidden border border-slate-700">
        <div
          className={`h-full ${bgColor} transition-all duration-300 ease-out`}
          style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
        />
        {threshold !== undefined && (
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-yellow-300 z-10"
            style={{ left: `${threshold}%` }}
          />
        )}
      </div>
      {sublabel && <span className="text-xs text-slate-500">{sublabel}</span>}
    </div>
  );
}
