"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, ActivitySquare, Smartphone, LineChart } from "lucide-react";

export function MobileNav() {
  const pathname = usePathname();

  const navItems = [
    { name: "Dash", href: "/dashboard", icon: LayoutDashboard },
    { name: "rPPG", href: "/dashboard/scan", icon: ActivitySquare },
    { name: "Mobile", href: "/dashboard/ppg", icon: Smartphone },
    { name: "Stats", href: "/dashboard/reports", icon: LineChart },
  ];

  return (
    <nav className="md:hidden fixed bottom-0 left-0 right-0 border-t border-slate-800 bg-slate-900/95 backdrop-blur-xl z-50 px-6 py-2 flex items-center justify-between pb-[calc(env(safe-area-inset-bottom)+0.5rem)]">
      {navItems.map((item) => {
        const isActive = pathname === item.href;
        return (
          <Link
            key={item.name}
            href={item.href}
            className={`flex flex-col items-center gap-1 p-2 transition-all ${
              isActive 
                ? "text-[var(--color-accent-teal)]" 
                : "text-slate-500 hover:text-slate-300"
            }`}
          >
            <item.icon size={22} className={isActive ? "text-[var(--color-accent-teal)]" : "text-slate-500"} />
            <span className="text-[10px] font-semibold">{item.name}</span>
          </Link>
        );
      })}
    </nav>
  );
}
