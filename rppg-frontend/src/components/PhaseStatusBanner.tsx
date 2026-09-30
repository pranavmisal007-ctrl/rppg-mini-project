interface PhaseStatusBannerProps {
  phase: number;
}

export function PhaseStatusBanner({ phase }: PhaseStatusBannerProps) {
  const isPhase1 = phase === 1;

  return (
    <div
      className={`px-4 py-2 rounded-full text-xs font-bold tracking-wide border transition-all duration-500 ${
        isPhase1
          ? "bg-[var(--color-accent-teal)]/10 border-[var(--color-accent-teal)]/30 text-[var(--color-accent-teal)]"
          : phase === 2 ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-500"
          : "bg-blue-500/10 border-blue-500/30 text-blue-500"
      }`}
    >
      {isPhase1 ? (
        <span className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-[var(--color-accent-teal)] animate-pulse" />
          PHASE 1 — Human Presence & Spatial Mapping
        </span>
      ) : phase === 2 ? (
        <span className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
          PHASE 2 — Signal Assessment
        </span>
      ) : (
        <span className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-blue-500" />
          PHASE 3 — Signal Extraction & Filtering
        </span>
      )}
    </div>
  );
}
