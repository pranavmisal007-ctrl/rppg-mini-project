import { ReactNode } from "react";
import { LucideIcon } from "lucide-react";

interface MetricCardProps {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
}

export function MetricCard({ title, icon: Icon, children }: MetricCardProps) {
  return (
    <div className="bg-slate-900/60 backdrop-blur border border-slate-700/50 rounded-2xl p-5 mb-4">
      <div className="flex items-center gap-2 mb-4">
        <Icon size={18} className="text-slate-400" />
        <h2 className="text-xs font-semibold tracking-widest uppercase text-slate-400">
          {title}
        </h2>
      </div>
      <div className="space-y-4">{children}</div>
    </div>
  );
}
