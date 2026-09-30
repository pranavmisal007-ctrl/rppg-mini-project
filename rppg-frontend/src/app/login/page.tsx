"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ActivitySquare, Mail, Lock, ArrowRight } from "lucide-react";

export default function LoginPage() {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    // Simulate network request
    setTimeout(() => {
      router.push("/dashboard");
    }, 1000);
  };

  return (
    <div className="min-h-screen flex items-center justify-center relative overflow-hidden bg-[var(--background)]">
      {/* Abstract Background Elements */}
      <div className="absolute top-[-10%] left-[-10%] w-96 h-96 bg-[var(--color-accent-teal)]/20 rounded-full blur-[100px]" />
      <div className="absolute bottom-[-10%] right-[-10%] w-96 h-96 bg-emerald-500/20 rounded-full blur-[100px]" />

      <div className="w-full max-w-md relative z-10 p-8 sm:p-10 bg-slate-900/60 backdrop-blur-xl border border-slate-800 rounded-3xl shadow-2xl animate-slide-up">
        <div className="flex justify-center mb-8">
          <div className="p-3 bg-slate-800 rounded-2xl border border-slate-700 shadow-lg">
            <ActivitySquare className="text-[var(--color-accent-teal)]" size={40} />
          </div>
        </div>

        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold tracking-tight text-white mb-2">Welcome Back</h1>
          <p className="text-slate-400 text-sm">Sign in to your personalized health dashboard</p>
        </div>

        <form onSubmit={handleLogin} className="space-y-5" suppressHydrationWarning>
          <div className="space-y-1">
            <label className="text-xs font-semibold uppercase text-slate-400 ml-1">Email</label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
              <input 
                type="email" 
                required
                defaultValue="user@example.com"
                className="w-full bg-slate-950/50 border border-slate-800 rounded-xl py-3 pl-10 pr-4 text-slate-200 focus:outline-none focus:border-[var(--color-accent-teal)] transition-colors"
                placeholder="Enter your email"
                suppressHydrationWarning
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex justify-between items-center ml-1">
              <label className="text-xs font-semibold uppercase text-slate-400">Password</label>
              <a href="#" className="text-xs text-[var(--color-accent-teal)] hover:underline">Forgot?</a>
            </div>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
              <input 
                type="password" 
                required
                defaultValue="password123"
                className="w-full bg-slate-950/50 border border-slate-800 rounded-xl py-3 pl-10 pr-4 text-slate-200 focus:outline-none focus:border-[var(--color-accent-teal)] transition-colors"
                placeholder="Enter your password"
                suppressHydrationWarning
              />
            </div>
          </div>

          <button 
            type="submit" 
            disabled={isLoading}
            className="w-full flex items-center justify-center gap-2 bg-gradient-to-r from-[var(--color-accent-teal)] to-emerald-400 hover:from-[var(--color-accent-teal)] hover:to-emerald-500 text-slate-950 font-bold py-3 px-4 rounded-xl transition-all shadow-lg shadow-[var(--color-accent-teal)]/20 hover:shadow-[var(--color-accent-teal)]/40 disabled:opacity-70 mt-6"
            suppressHydrationWarning
          >
            {isLoading ? "Authenticating..." : "Sign In"}
            {!isLoading && <ArrowRight size={18} />}
          </button>
        </form>

        <p className="text-center text-sm text-slate-400 mt-8">
          Don't have an account? <Link href="/signup" className="text-emerald-400 font-semibold hover:underline">Create one</Link>
        </p>
      </div>
    </div>
  );
}
