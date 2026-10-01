"use client";

import { Activity, Heart, Wind, ScanLine, Info, ArrowRight } from "lucide-react";
import Link from "next/link";
import { useScans, useHydrated, useProfileName, latest, classify, timeAgo, type ScanRecord } from "../../lib/scanStore";

const sourceLabel = (r: ScanRecord) => (r.source === "face" ? "Face scan (rPPG)" : "Contact PPG");

const formatWhen = (ts: number) => {
  const d = new Date(ts);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diffDays = Math.round((today.getTime() - day) / 86400000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (diffDays === 0) return `Today, ${time}`;
  if (diffDays === 1) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
};

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

export default function DashboardOverview() {
  const scans = useScans();
  const ready = useHydrated();
  const name = useProfileName();

  const lastHr = latest(scans);
  const lastHrv = latest(scans, (r) => r.hrv !== undefined);
  const lastBreath = latest(scans, (r) => r.breathing !== undefined);
  const recent = scans.slice(-5).reverse();

  const stats = [
    {
      label: "Heart Rate", icon: Heart, color: "text-rose-500", bg: "bg-rose-500/10", unit: "BPM",
      value: lastHr ? String(Math.round(lastHr.bpm)) : "--",
      note: lastHr ? `${sourceLabel(lastHr)}, ${timeAgo(lastHr.ts)}${lastHr.inRange ? "" : ` (measured ${Math.round(lastHr.bpmRaw)})`}` : "No scan yet",
    },
    {
      label: "HRV (RMSSD)", icon: Activity, color: "text-emerald-500", bg: "bg-emerald-500/10", unit: "ms",
      value: lastHrv ? String(Math.round(lastHrv.hrv!)) : "--",
      note: lastHrv ? `Contact PPG, ${timeAgo(lastHrv.ts)}` : "Needs a contact PPG scan",
    },
    {
      label: "Breathing Rate", icon: Wind, color: "text-blue-500", bg: "bg-blue-500/10", unit: "/min",
      value: lastBreath ? String(Math.round(lastBreath.breathing!)) : "--",
      note: lastBreath ? `Contact PPG, ${timeAgo(lastBreath.ts)}` : "Needs a contact PPG scan",
    },
    {
      label: "Scans Recorded", icon: ScanLine, color: "text-[var(--color-accent-teal)]", bg: "bg-[var(--color-accent-teal)]/10", unit: "",
      value: String(scans.length),
      note: scans.length ? `Since ${new Date(scans[0].ts).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}` : "Saved in this browser",
    },
  ];

  return (
    <div className="p-6 md:p-10 space-y-8 animate-slide-up">
      {/* Welcome Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-slate-900 to-slate-800 border border-slate-700 p-8 shadow-2xl">
        <div className="absolute right-0 top-0 w-64 h-64 bg-[var(--color-accent-teal)]/10 rounded-full blur-[80px]" />
        <div className="relative z-10 max-w-2xl">
          <h1 className="text-3xl font-bold text-white mb-2" suppressHydrationWarning>
            {ready ? `${greeting()}${name ? `, ${name.split(" ")[0]}` : ""}!` : "Welcome!"}
          </h1>
          <p className="text-slate-400 mb-6">
            {!ready
              ? " "
              : lastHr
                ? `Your last reading was ${Math.round(lastHr.bpm)} BPM (${classify(lastHr)}), ${timeAgo(lastHr.ts)}.`
                : "No scans yet. Start a live scan to record your first reading."}
          </p>
          <Link href="/dashboard/scan" className="inline-flex items-center gap-2 bg-[var(--color-accent-teal)] hover:bg-[var(--color-accent-teal)]/90 text-slate-950 font-bold py-2.5 px-5 rounded-xl transition-colors">
            Start Live Scan <Activity size={18} />
          </Link>
        </div>
      </div>

      {/* Quick Stats Grid: latest measured values only */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat, i) => (
          <div key={i} className="bg-slate-900/50 border border-slate-800 rounded-2xl p-5 hover:bg-slate-800/50 transition-colors">
            <div className="flex items-center gap-3 mb-4">
              <div className={`p-2 rounded-lg ${stat.bg}`}>
                <stat.icon size={20} className={stat.color} />
              </div>
              <h3 className="text-sm font-semibold text-slate-400 uppercase tracking-wider">{stat.label}</h3>
            </div>
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-bold text-white">{ready ? stat.value : "--"}</span>
              <span className="text-slate-500 font-medium">{stat.unit}</span>
            </div>
            <p className="text-xs text-slate-500 mt-2">{ready ? stat.note : " "}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Recent Activity */}
        <div className="lg:col-span-2 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-slate-200">Recent Scans</h2>
            <Link href="/dashboard/reports" className="text-sm text-[var(--color-accent-teal)] hover:underline flex items-center gap-1">
              View All <ArrowRight size={14} />
            </Link>
          </div>
          <div className="bg-slate-900/50 border border-slate-800 rounded-2xl overflow-hidden">
            {ready && recent.length === 0 && (
              <div className="p-8 text-center text-sm text-slate-500">
                Nothing here yet. Results from your scans appear here as soon as they are measured.
              </div>
            )}
            {recent.map((scan, i) => {
              const result = classify(scan);
              return (
                <div key={scan.id} className={`p-5 flex items-center justify-between ${i !== recent.length - 1 ? 'border-b border-slate-800' : ''}`}>
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 rounded-full bg-slate-800 flex items-center justify-center border border-slate-700">
                      <Activity size={18} className="text-slate-400" />
                    </div>
                    <div>
                      <h4 className="text-slate-200 font-medium">{sourceLabel(scan)} · {Math.round(scan.bpm)} BPM</h4>
                      <p className="text-xs text-slate-500">{formatWhen(scan.ts)}</p>
                    </div>
                  </div>
                  <div className={`px-3 py-1 rounded-full text-xs font-medium border ${
                    result === 'Normal' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                  }`}>
                    {result}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* What is measured */}
        <div className="space-y-4">
          <h2 className="text-lg font-bold text-slate-200">About these numbers</h2>
          <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-5 space-y-3 text-sm text-slate-400">
            <div className="flex items-start gap-3">
              <Info size={18} className="text-slate-500 mt-0.5 shrink-0" />
              <p>Every value on this page comes from a scan you ran, stored in this browser only.</p>
            </div>
            <ul className="list-disc pl-9 space-y-1 text-slate-500">
              <li>Heart rate: face scan and contact PPG</li>
              <li>HRV and breathing rate: contact PPG</li>
              <li>SpO₂ and stress are not measured</li>
            </ul>
            <hr className="border-slate-800" />
            <Link href="/dashboard/ppg" className="block w-full text-center py-2 border border-slate-700 hover:border-slate-600 rounded-xl font-medium text-slate-300 transition-colors">
              Take a contact PPG reading
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
