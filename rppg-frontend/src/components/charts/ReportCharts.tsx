"use client";

import {
  LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer, Legend, AreaChart, Area
} from "recharts";
import type { Bucket } from "../../lib/scanStore";

// All charts plot saved scan results (see lib/scanStore). A bucket with no scans has hr = null and
// is drawn as a gap, never as an invented value.

const HR_DOMAIN: [string, string] = ["dataMin - 8", "dataMax + 8"];

const CustomTooltip = ({ active, payload, label }: any) => {
  if (active && payload && payload.length) {
    return (
      <div className="bg-slate-900 border border-slate-700 p-3 rounded-lg shadow-xl">
        <p className="text-slate-300 font-semibold mb-1">{label}</p>
        {payload.map((entry: any, index: number) => (
          <p key={index} className="text-sm" style={{ color: entry.color }}>
            {entry.name}: <span className="font-bold">{entry.value}</span>
          </p>
        ))}
        {payload[0]?.payload?.scans !== undefined && (
          <p className="text-xs text-slate-500 mt-1">{payload[0].payload.scans} scan(s)</p>
        )}
      </div>
    );
  }
  return null;
};

export function WeeklyChart({ data }: { data: Bucket[] }) {
  const hasHrv = data.some((d) => d.hrv !== null);
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
        <XAxis dataKey="label" stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} />
        <YAxis stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} domain={HR_DOMAIN} allowDecimals={false} />
        <Tooltip content={<CustomTooltip />} />
        <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }} />
        <Line
          type="monotone"
          dataKey="hr"
          name="Avg heart rate (bpm)"
          stroke="var(--color-accent-teal)"
          strokeWidth={3}
          connectNulls
          dot={{ r: 4, fill: "var(--color-accent-teal)", strokeWidth: 0 }}
          activeDot={{ r: 6 }}
        />
        {hasHrv && (
          <Line
            type="monotone"
            dataKey="hrv"
            name="Avg HRV, RMSSD (ms)"
            stroke="#f43f5e"
            strokeWidth={3}
            connectNulls
            dot={{ r: 4, fill: "#f43f5e", strokeWidth: 0 }}
          />
        )}
      </LineChart>
    </ResponsiveContainer>
  );
}

export function YearlyChart({ data }: { data: Bucket[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
        <XAxis dataKey="label" stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} />
        <YAxis stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} domain={HR_DOMAIN} allowDecimals={false} />
        <Tooltip content={<CustomTooltip />} cursor={{ fill: '#1e293b' }} />
        <Bar dataKey="hr" name="Avg monthly heart rate (bpm)" fill="#10b981" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function LifetimeChart({ data }: { data: Bucket[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
        <defs>
          <linearGradient id="colorHr" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="var(--color-accent-teal)" stopOpacity={0.3}/>
            <stop offset="95%" stopColor="var(--color-accent-teal)" stopOpacity={0}/>
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
        <XAxis dataKey="label" stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} />
        <YAxis stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} domain={HR_DOMAIN} allowDecimals={false} />
        <Tooltip content={<CustomTooltip />} />
        <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }} />
        <Area type="monotone" dataKey="hr" name="Avg heart rate (bpm)" stroke="var(--color-accent-teal)" fillOpacity={1} fill="url(#colorHr)" connectNulls />
      </AreaChart>
    </ResponsiveContainer>
  );
}
