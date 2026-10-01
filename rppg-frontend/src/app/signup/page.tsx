"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ActivitySquare, Mail, Lock, User, ArrowRight } from "lucide-react";
import { setProfileName } from "../../lib/scanStore";

export default function SignupPage() {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);

  const handleSignup = (e: React.FormEvent) => {
    e.preventDefault();
    const fullName = new FormData(e.currentTarget as HTMLFormElement).get("fullName");
    if (typeof fullName === "string") setProfileName(fullName);
    setIsLoading(true);
    // Simulate network request
    setTimeout(() => {
      router.push("/dashboard");
    }, 1200);
  };

  return (
    <div className="min-h-screen flex items-center justify-center relative overflow-hidden bg-[var(--background)] py-10">
      {/* Abstract Background Elements */}
      <div className="absolute top-[-10%] right-[-10%] w-96 h-96 bg-emerald-500/20 rounded-full blur-[100px]" />
      <div className="absolute bottom-[-10%] left-[-10%] w-96 h-96 bg-[var(--color-accent-teal)]/20 rounded-full blur-[100px]" />

      <div className="w-full max-w-md relative z-10 p-8 sm:p-10 bg-slate-900/60 backdrop-blur-xl border border-slate-800 rounded-3xl shadow-2xl animate-slide-up">
        <div className="flex justify-center mb-6">
          <div className="p-3 bg-slate-800 rounded-2xl border border-slate-700 shadow-lg">
            <ActivitySquare className="text-emerald-400" size={32} />
          </div>
        </div>

        <div className="text-center mb-8">
          <h1 className="text-2xl font-bold tracking-tight text-white mb-2">Create Account</h1>
          <p className="text-slate-400 text-sm">Join VitalSync for personalized health tracking</p>
        </div>

        <form onSubmit={handleSignup} className="space-y-4" suppressHydrationWarning>
          <div className="space-y-1">
            <label className="text-xs font-semibold uppercase text-slate-400 ml-1">Full Name</label>
            <div className="relative">
              <User className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
              <input 
                type="text" 
                name="fullName"
                required
                className="w-full bg-slate-950/50 border border-slate-800 rounded-xl py-2.5 pl-10 pr-4 text-slate-200 focus:outline-none focus:border-emerald-500 transition-colors"
                placeholder="John Doe"
                suppressHydrationWarning
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold uppercase text-slate-400 ml-1">Email</label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
              <input 
                type="email" 
                required
                className="w-full bg-slate-950/50 border border-slate-800 rounded-xl py-2.5 pl-10 pr-4 text-slate-200 focus:outline-none focus:border-emerald-500 transition-colors"
                placeholder="john@example.com"
                suppressHydrationWarning
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold uppercase text-slate-400 ml-1">Password</label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
              <input 
                type="password" 
                required
                className="w-full bg-slate-950/50 border border-slate-800 rounded-xl py-2.5 pl-10 pr-4 text-slate-200 focus:outline-none focus:border-emerald-500 transition-colors"
                placeholder="Create a strong password"
                suppressHydrationWarning
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 pt-2">
            <div className="space-y-1">
              <label className="text-xs font-semibold uppercase text-slate-400 ml-1">Age</label>
              <input 
                type="number" 
                required
                className="w-full bg-slate-950/50 border border-slate-800 rounded-xl py-2.5 px-4 text-slate-200 focus:outline-none focus:border-emerald-500 transition-colors"
                placeholder="e.g. 28"
                suppressHydrationWarning
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold uppercase text-slate-400 ml-1">Weight (kg)</label>
              <input 
                type="number" 
                required
                className="w-full bg-slate-950/50 border border-slate-800 rounded-xl py-2.5 px-4 text-slate-200 focus:outline-none focus:border-emerald-500 transition-colors"
                placeholder="e.g. 70"
                suppressHydrationWarning
              />
            </div>
          </div>

          <button 
            type="submit" 
            disabled={isLoading}
            className="w-full flex items-center justify-center gap-2 bg-gradient-to-r from-emerald-500 to-[var(--color-accent-teal)] hover:from-emerald-600 hover:to-[var(--color-accent-teal)] text-slate-950 font-bold py-3 px-4 rounded-xl transition-all shadow-lg shadow-emerald-500/20 hover:shadow-emerald-500/40 disabled:opacity-70 mt-4"
            suppressHydrationWarning
          >
            {isLoading ? "Creating Account..." : "Create Account"}
            {!isLoading && <ArrowRight size={18} />}
          </button>
        </form>

        <p className="text-center text-sm text-slate-400 mt-6">
          Already have an account? <Link href="/login" className="text-[var(--color-accent-teal)] font-semibold hover:underline">Log in</Link>
        </p>
      </div>
    </div>
  );
}
