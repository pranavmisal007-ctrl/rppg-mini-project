"use client";

import { Activity, Heart, Wind, Brain, Calendar, Clock, ArrowRight } from "lucide-react";
import Link from "next/link";
import { MetricCard } from "../../components/MetricCard";

export default function DashboardOverview() {
  const stats = [
    { label: "Heart Rate", value: "72", unit: "BPM", icon: Heart, color: "text-rose-500", bg: "bg-rose-500/10" },
    { label: "SpO2", value: "98", unit: "%", icon: Wind, color: "text-blue-500", bg: "bg-blue-500/10" },
    { label: "HRV", value: "45", unit: "ms", icon: Activity, color: "text-emerald-500", bg: "bg-emerald-500/10" },
    { label: "Stress Level", value: "Low", unit: "", icon: Brain, color: "text-[var(--color-accent-teal)]", bg: "bg-[var(--color-accent-teal)]/10" },
  ];

  const recentScans = [
    { id: 1, date: "Today, 08:30 AM", type: "Morning Routine", result: "Optimal" },
    { id: 2, date: "Yesterday, 09:15 PM", type: "Post-Workout", result: "Elevated HR" },
    { id: 3, date: "Yesterday, 07:00 AM", type: "Morning Routine", result: "Optimal" },
  ];

  return (
    <div className="p-6 md:p-10 space-y-8 animate-slide-up">
      {/* Welcome Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-slate-900 to-slate-800 border border-slate-700 p-8 shadow-2xl">
        <div className="absolute right-0 top-0 w-64 h-64 bg-[var(--color-accent-teal)]/10 rounded-full blur-[80px]" />
        <div className="relative z-10 max-w-2xl">
          <h1 className="text-3xl font-bold text-white mb-2">Good morning, John!</h1>
          <p className="text-slate-400 mb-6">Your vital signs are looking great today. You're maintaining a healthy resting heart rate and low stress levels.</p>
          <Link href="/dashboard/scan" className="inline-flex items-center gap-2 bg-[var(--color-accent-teal)] hover:bg-[var(--color-accent-teal)]/90 text-slate-950 font-bold py-2.5 px-5 rounded-xl transition-colors">
            Start Live Scan <Activity size={18} />
          </Link>
        </div>
      </div>

      {/* Quick Stats Grid */}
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
              <span className="text-3xl font-bold text-white">{stat.value}</span>
              <span className="text-slate-500 font-medium">{stat.unit}</span>
            </div>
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
            {recentScans.map((scan, i) => (
              <div key={scan.id} className={`p-5 flex items-center justify-between ${i !== recentScans.length - 1 ? 'border-b border-slate-800' : ''}`}>
                <div className="flex items-center gap-4">
                  <div className="w-10 h-10 rounded-full bg-slate-800 flex items-center justify-center border border-slate-700">
                    <Activity size={18} className="text-slate-400" />
                  </div>
                  <div>
                    <h4 className="text-slate-200 font-medium">{scan.type}</h4>
                    <p className="text-xs text-slate-500">{scan.date}</p>
                  </div>
                </div>
                <div className={`px-3 py-1 rounded-full text-xs font-medium border ${
                  scan.result === 'Optimal' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                }`}>
                  {scan.result}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Upcoming Appointments */}
        <div className="space-y-4">
          <h2 className="text-lg font-bold text-slate-200">Upcoming</h2>
          <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-start gap-4">
              <div className="bg-rose-500/10 p-3 rounded-xl border border-rose-500/20">
                <Calendar size={24} className="text-rose-500" />
              </div>
              <div>
                <h4 className="text-slate-200 font-medium">Cardiologist Visit</h4>
                <p className="text-sm text-slate-400">Dr. Sarah Jenkins</p>
                <div className="flex items-center gap-2 mt-2 text-xs text-slate-500 font-medium">
                  <Clock size={14} /> Oct 15, 10:00 AM
                </div>
              </div>
            </div>
            
            <hr className="border-slate-800" />
            
            <button className="w-full py-2 border border-slate-700 hover:border-slate-600 rounded-xl text-sm font-medium text-slate-300 transition-colors" suppressHydrationWarning>
              Schedule Appointment
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
