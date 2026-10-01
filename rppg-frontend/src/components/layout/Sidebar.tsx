"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, ActivitySquare, LineChart, LogOut, Settings, Smartphone } from "lucide-react";

export function Sidebar() {
  const pathname = usePathname();

  const navItems = [
    { name: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
    { name: "Live Scan", href: "/dashboard/scan", icon: ActivitySquare },
    { name: "Contact PPG", href: "/dashboard/ppg", icon: Smartphone },
    { name: "Reports", href: "/dashboard/reports", icon: LineChart },
    { name: "Settings", href: "#", icon: Settings },
  ];

  return (
    <aside className="w-64 border-r border-slate-800 bg-slate-900/50 hidden md:flex flex-col">
      <div className="h-16 flex items-center px-6 border-b border-slate-800">
        <ActivitySquare className="text-emerald-500 mr-2" size={24} />
        <span className="text-lg font-bold tracking-wide text-slate-100">Vital<span className="text-emerald-500">Sync</span></span>
      </div>
      
      <nav className="flex-1 py-6 px-4 space-y-2">
        {navItems.map((item) => {
          const isActive = pathname === item.href;
          return (
            <Link
              key={item.name}
              href={item.href}
              className={`flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 font-medium text-sm ${
                isActive 
                  ? "bg-[var(--color-accent-teal)]/10 text-[var(--color-accent-teal)] border border-[var(--color-accent-teal)]/20 shadow-[0_0_15px_rgba(0,212,255,0.1)]" 
                  : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              <item.icon size={18} className={isActive ? "text-[var(--color-accent-teal)]" : "text-slate-500"} />
              {item.name}
            </Link>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-800">
        <Link href="/login" className="flex items-center gap-3 px-4 py-3 rounded-xl text-slate-400 hover:bg-red-500/10 hover:text-red-400 transition-colors text-sm font-medium">
          <LogOut size={18} />
          Logout
        </Link>
      </div>
    </aside>
  );
}
