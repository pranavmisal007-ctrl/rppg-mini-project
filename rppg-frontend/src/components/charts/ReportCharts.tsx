"use client";

import { 
  LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, 
  Tooltip, ResponsiveContainer, Legend, AreaChart, Area
} from "recharts";
import { ChartDataPoint } from "../../lib/types";

// --- Mock Data ---

export const weeklyData: ChartDataPoint[] = [
  { date: "Mon", value: 72, secondaryValue: 35 },
  { date: "Tue", value: 74, secondaryValue: 42 },
  { date: "Wed", value: 70, secondaryValue: 30 },
  { date: "Thu", value: 75, secondaryValue: 50 },
  { date: "Fri", value: 71, secondaryValue: 38 },
  { date: "Sat", value: 68, secondaryValue: 25 },
  { date: "Sun", value: 69, secondaryValue: 28 },
];

export const yearlyData: ChartDataPoint[] = [
  { date: "Jan", value: 76 },
  { date: "Feb", value: 75 },
  { date: "Mar", value: 73 },
  { date: "Apr", value: 74 },
  { date: "May", value: 71 },
  { date: "Jun", value: 70 },
  { date: "Jul", value: 69 },
  { date: "Aug", value: 70 },
  { date: "Sep", value: 71 },
  { date: "Oct", value: 70 },
  { date: "Nov", value: 68 },
  { date: "Dec", value: 69 },
];

export const lifetimeData: ChartDataPoint[] = [
  { date: "2019", value: 80, secondaryValue: 95 },
  { date: "2020", value: 78, secondaryValue: 96 },
  { date: "2021", value: 76, secondaryValue: 97 },
  { date: "2022", value: 75, secondaryValue: 97 },
  { date: "2023", value: 72, secondaryValue: 98 },
  { date: "2024", value: 69, secondaryValue: 98 },
];

// --- Custom Tooltip ---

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
      </div>
    );
  }
  return null;
};

// --- Chart Components ---

export function WeeklyChart() {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={weeklyData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
        <XAxis dataKey="date" stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} />
        <YAxis stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} />
        <Tooltip content={<CustomTooltip />} />
        <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }} />
        <Line 
          type="monotone" 
          dataKey="value" 
          name="Resting HR (bpm)" 
          stroke="var(--color-accent-teal)" 
          strokeWidth={3} 
          dot={{ r: 4, fill: "var(--color-accent-teal)", strokeWidth: 0 }}
          activeDot={{ r: 6 }} 
        />
        <Line 
          type="monotone" 
          dataKey="secondaryValue" 
          name="Stress Score (0-100)" 
          stroke="#f43f5e" 
          strokeWidth={3} 
          dot={{ r: 4, fill: "#f43f5e", strokeWidth: 0 }}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}

export function YearlyChart() {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={yearlyData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
        <XAxis dataKey="date" stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} />
        <YAxis stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} domain={['dataMin - 5', 'dataMax + 5']} />
        <Tooltip content={<CustomTooltip />} cursor={{ fill: '#1e293b' }} />
        <Bar dataKey="value" name="Avg Monthly HR (bpm)" fill="#10b981" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function LifetimeChart() {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={lifetimeData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
        <defs>
          <linearGradient id="colorHr" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="var(--color-accent-teal)" stopOpacity={0.3}/>
            <stop offset="95%" stopColor="var(--color-accent-teal)" stopOpacity={0}/>
          </linearGradient>
          <linearGradient id="colorSpo2" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3}/>
            <stop offset="95%" stopColor="#3b82f6" stopOpacity={0}/>
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
        <XAxis dataKey="date" stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} />
        <YAxis stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} domain={[60, 100]} />
        <Tooltip content={<CustomTooltip />} />
        <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }} />
        <Area type="monotone" dataKey="value" name="Resting HR" stroke="var(--color-accent-teal)" fillOpacity={1} fill="url(#colorHr)" />
        <Area type="monotone" dataKey="secondaryValue" name="Avg SpO2 %" stroke="#3b82f6" fillOpacity={1} fill="url(#colorSpo2)" />
      </AreaChart>
    </ResponsiveContainer>
  );
}
