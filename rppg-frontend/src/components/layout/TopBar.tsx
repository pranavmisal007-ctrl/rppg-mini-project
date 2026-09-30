import { Bell, Search, User } from "lucide-react";

export function TopBar() {
  return (
    <header className="h-16 border-b border-slate-800 bg-slate-900/50 flex items-center justify-between px-6 sticky top-0 z-20 backdrop-blur-md" suppressHydrationWarning>
      <div className="flex-1 max-w-md">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" size={16} />
          <input 
            type="text" 
            placeholder="Search reports, metrics..." 
            className="w-full bg-slate-800/50 border border-slate-700 rounded-full py-1.5 pl-10 pr-4 text-sm text-slate-200 focus:outline-none focus:border-[var(--color-accent-teal)] transition-colors"
            suppressHydrationWarning
          />
        </div>
      </div>
      
      <div className="flex items-center gap-4">
        <button className="relative p-2 text-slate-400 hover:text-slate-200 transition-colors" suppressHydrationWarning>
          <Bell size={20} />
          <span className="absolute top-1 right-1 w-2 h-2 bg-red-500 rounded-full border border-slate-900"></span>
        </button>
        
        <div className="h-8 w-8 rounded-full bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center border-2 border-slate-800 shadow-md">
          <User size={16} className="text-slate-900" />
        </div>
      </div>
    </header>
  );
}
