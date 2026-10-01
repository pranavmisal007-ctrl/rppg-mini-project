"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { WeeklyChart, YearlyChart, LifetimeChart } from "@/components/charts/ReportCharts";
import { LineChart, Calendar, TrendingDown, TrendingUp, Minus, ActivitySquare, Download, Trash2 } from "lucide-react";
import {
  useScans, useHydrated, clearScans, weeklyBuckets, monthlyBuckets, yearlyBuckets, type ScanRecord,
} from "@/lib/scanStore";

const DAY = 24 * 60 * 60 * 1000;

function toCsv(scans: ScanRecord[]) {
  const head = "time,source,bpm_reported,bpm_measured,in_range,hrv_rmssd_ms,breathing_per_min,confidence,snr_db,duration_s";
  const rows = scans.map((r) => [
    new Date(r.ts).toISOString(), r.source, r.bpm, r.bpmRaw, r.inRange,
    r.hrv ?? "", r.breathing ?? "", r.confidence ?? "", r.snrDb ?? "", r.durationS ?? "",
  ].join(","));
  return [head, ...rows].join("\n");
}

function downloadCsv(scans: ScanRecord[]) {
  const url = URL.createObjectURL(new Blob([toCsv(scans)], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "vitalsync-scans.csv";
  a.click();
  URL.revokeObjectURL(url);
}

export default function ReportsPage() {
  const [activeTab, setActiveTab] = useState<"weekly" | "yearly" | "lifetime">("weekly");
  const scans = useScans();
  const ready = useHydrated();

  const stats = useMemo(() => {
    const now = Date.now();
    const avg = (xs: ScanRecord[]) => (xs.length ? xs.reduce((a, r) => a + r.bpm, 0) / xs.length : null);
    const last7 = scans.filter((r) => r.ts > now - 7 * DAY);
    const prev7 = scans.filter((r) => r.ts > now - 14 * DAY && r.ts <= now - 7 * DAY);
    const days = new Set(last7.map((r) => new Date(r.ts).toDateString()));
    return {
      last7avg: avg(last7), prev7avg: avg(prev7), last7n: last7.length, prev7n: prev7.length,
      daysScanned: days.size,
      first: scans[0]?.ts,
      face: scans.filter((r) => r.source === "face").length,
      ppg: scans.filter((r) => r.source === "contact-ppg").length,
    };
  }, [scans]);

  const weekly = useMemo(() => weeklyBuckets(scans), [scans]);
  const monthly = useMemo(() => monthlyBuckets(scans), [scans]);
  const yearly = useMemo(() => yearlyBuckets(scans), [scans]);

  const delta = stats.last7avg !== null && stats.prev7avg !== null ? stats.last7avg - stats.prev7avg : null;
  const TrendIcon = delta === null || Math.abs(delta) < 1 ? Minus : delta < 0 ? TrendingDown : TrendingUp;

  const tabClass = (tab: string) =>
    `px-4 py-2 rounded-lg text-sm font-medium transition-all ${
      activeTab === tab
        ? "bg-slate-800 text-[var(--color-accent-teal)] shadow-md"
        : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
    }`;

  return (
    <div className="p-6 md:p-10 space-y-6 animate-slide-up h-full flex flex-col">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <LineChart className="text-emerald-500" />
            Health Reports
          </h1>
          <p className="text-sm text-slate-400 mt-1">Your measured heart-rate history, saved in this browser.</p>
        </div>

        <div className="flex items-center gap-3 self-start sm:self-auto">
          <div className="flex bg-slate-900/50 p-1 rounded-xl border border-slate-800">
            <button onClick={() => setActiveTab("weekly")} className={tabClass("weekly")}>Weekly</button>
            <button onClick={() => setActiveTab("yearly")} className={tabClass("yearly")}>Yearly</button>
            <button onClick={() => setActiveTab("lifetime")} className={tabClass("lifetime")}>Lifetime</button>
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-[400px] bg-slate-900/40 border border-slate-800 rounded-3xl p-6 relative">
        {!ready ? null : scans.length === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center gap-3 px-6">
            <p className="text-slate-300 font-medium">No scans recorded yet</p>
            <p className="text-sm text-slate-500 max-w-md">Complete a live scan or a contact PPG measurement and the result will appear here.</p>
            <Link href="/dashboard/scan" className="mt-2 bg-[var(--color-accent-teal)] text-slate-950 font-bold py-2 px-5 rounded-xl">Start a scan</Link>
          </div>
        ) : (
          <>
            {activeTab === "weekly" && <WeeklyChart data={weekly} />}
            {activeTab === "yearly" && <YearlyChart data={monthly} />}
            {activeTab === "lifetime" && <LifetimeChart data={yearly} />}
          </>
        )}
      </div>

      {/* Insights, computed from the saved scans only */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4">
        <div className="bg-emerald-500/10 border border-emerald-500/20 p-5 rounded-2xl flex items-start gap-4">
          <div className="bg-emerald-500/20 p-2 rounded-lg">
            <TrendIcon className="text-emerald-400" size={20} />
          </div>
          <div>
            <h4 className="text-emerald-400 font-semibold mb-1">Heart-rate trend</h4>
            <p className="text-sm text-slate-300">
              {delta === null
                ? "Not enough data yet: this needs scans in both the last 7 days and the 7 days before."
                : Math.abs(delta) < 1
                  ? `Steady: ${stats.last7avg!.toFixed(0)} bpm on average, about the same as the previous 7 days (${stats.prev7avg!.toFixed(0)} bpm).`
                  : `Your average is ${stats.last7avg!.toFixed(0)} bpm over the last 7 days, ${Math.abs(delta).toFixed(0)} bpm ${delta < 0 ? "lower" : "higher"} than the 7 days before (${stats.prev7avg!.toFixed(0)} bpm).`}
            </p>
          </div>
        </div>

        <div className="bg-blue-500/10 border border-blue-500/20 p-5 rounded-2xl flex items-start gap-4">
          <div className="bg-blue-500/20 p-2 rounded-lg">
            <ActivitySquare className="text-blue-400" size={20} />
          </div>
          <div>
            <h4 className="text-blue-400 font-semibold mb-1">Scan consistency</h4>
            <p className="text-sm text-slate-300">
              {stats.last7n === 0
                ? "No scans in the last 7 days."
                : `You scanned on ${stats.daysScanned} of the last 7 days (${stats.last7n} scan${stats.last7n === 1 ? "" : "s"}).`}
            </p>
          </div>
        </div>

        <div className="bg-slate-800/50 border border-slate-700 p-5 rounded-2xl flex items-start gap-4">
          <div className="bg-slate-700 p-2 rounded-lg">
            <Calendar className="text-slate-300" size={20} />
          </div>
          <div>
            <h4 className="text-slate-300 font-semibold mb-1">Stored on this device</h4>
            <p className="text-sm text-slate-400">
              {stats.first
                ? `Tracking since ${new Date(stats.first).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}: ${scans.length} scan${scans.length === 1 ? "" : "s"} (${stats.face} face, ${stats.ppg} contact PPG). Data lives in this browser only.`
                : "Nothing stored yet. Results are saved in this browser only."}
            </p>
          </div>
        </div>
      </div>

      {scans.length > 0 && (
        <div className="flex flex-wrap gap-3 justify-end">
          <button
            onClick={() => downloadCsv(scans)}
            className="flex items-center gap-2 px-4 py-2 border border-slate-700 bg-slate-800 hover:bg-slate-700 rounded-xl text-sm font-medium transition-colors"
          >
            <Download size={16} /> Export CSV
          </button>
          <button
            onClick={() => { if (window.confirm("Delete all saved scan results from this browser? This cannot be undone.")) clearScans(); }}
            className="flex items-center gap-2 px-4 py-2 border border-rose-500/40 text-rose-400 hover:bg-rose-500/10 rounded-xl text-sm font-medium transition-colors"
          >
            <Trash2 size={16} /> Clear saved data
          </button>
        </div>
      )}
    </div>
  );
}
