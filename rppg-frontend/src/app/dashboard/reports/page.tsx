"use client";

import { useState } from "react";
import { WeeklyChart, YearlyChart, LifetimeChart } from "@/components/charts/ReportCharts";
import { LineChart, Calendar, TrendingDown, ActivitySquare } from "lucide-react";

export default function ReportsPage() {
  const [activeTab, setActiveTab] = useState<"weekly" | "yearly" | "lifetime">("weekly");

  return (
    <div className="p-6 md:p-10 space-y-6 animate-slide-up h-full flex flex-col">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <LineChart className="text-emerald-500" />
            Health Reports
          </h1>
          <p className="text-sm text-slate-400 mt-1">Review your historical vital signs and cardiovascular progress.</p>
        </div>
        
        {/* Custom Tabs */}
        <div className="flex bg-slate-900/50 p-1 rounded-xl border border-slate-800 self-start sm:self-auto">
          <button
            onClick={() => setActiveTab("weekly")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "weekly" 
                ? "bg-slate-800 text-[var(--color-accent-teal)] shadow-md" 
                : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
            }`}
          >
            Weekly
          </button>
          <button
            onClick={() => setActiveTab("yearly")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "yearly" 
                ? "bg-slate-800 text-[var(--color-accent-teal)] shadow-md" 
                : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
            }`}
          >
            Yearly
          </button>
          <button
            onClick={() => setActiveTab("lifetime")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === "lifetime" 
                ? "bg-slate-800 text-[var(--color-accent-teal)] shadow-md" 
                : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
            }`}
          >
            Lifetime
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-[400px] bg-slate-900/40 border border-slate-800 rounded-3xl p-6 relative">
        {activeTab === "weekly" && <WeeklyChart />}
        {activeTab === "yearly" && <YearlyChart />}
        {activeTab === "lifetime" && <LifetimeChart />}
      </div>

      {/* Insights Section */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4">
        <div className="bg-emerald-500/10 border border-emerald-500/20 p-5 rounded-2xl flex items-start gap-4">
          <div className="bg-emerald-500/20 p-2 rounded-lg">
            <TrendingDown className="text-emerald-400" size={20} />
          </div>
          <div>
            <h4 className="text-emerald-400 font-semibold mb-1">Resting HR Improved</h4>
            <p className="text-sm text-slate-300">Your average resting heart rate has dropped by 4 bpm this month, indicating improved cardiovascular fitness.</p>
          </div>
        </div>
        
        <div className="bg-blue-500/10 border border-blue-500/20 p-5 rounded-2xl flex items-start gap-4">
          <div className="bg-blue-500/20 p-2 rounded-lg">
            <ActivitySquare className="text-blue-400" size={20} />
          </div>
          <div>
            <h4 className="text-blue-400 font-semibold mb-1">Consistent Scans</h4>
            <p className="text-sm text-slate-300">You've completed your morning rPPG scan 6 out of 7 days this week. Keep up the great habit!</p>
          </div>
        </div>

        <div className="bg-slate-800/50 border border-slate-700 p-5 rounded-2xl flex items-start gap-4">
          <div className="bg-slate-700 p-2 rounded-lg">
            <Calendar className="text-slate-300" size={20} />
          </div>
          <div>
            <h4 className="text-slate-300 font-semibold mb-1">Data Longevity</h4>
            <p className="text-sm text-slate-400">You have been tracking your vitals since 2019. Long-term trends show a 12% improvement in overall metrics.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
