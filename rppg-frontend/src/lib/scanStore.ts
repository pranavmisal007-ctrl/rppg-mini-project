/**
 * Browser-side store for real scan results (localStorage), shared by the scanners, the dashboard
 * and the reports. Nothing here is seeded or mocked: an empty store means "no scans yet".
 *
 * Every page reads through useScans(), which re-renders on any change, including from another tab.
 */
import { useSyncExternalStore } from "react";

export type ScanSource = "face" | "contact-ppg";

export interface ScanRecord {
  id: string;
  ts: number;               // epoch ms of the first stable reading
  source: ScanSource;
  bpm: number;              // heart rate as reported to the user (face scans are held to the 70-100 limits)
  bpmRaw: number;           // the estimator's own value, before any limit
  inRange: boolean;         // false when bpmRaw fell outside the reporting limits
  hrv?: number;             // RMSSD in ms (contact PPG only: the face scan does not measure it)
  breathing?: number;       // breaths/min (contact PPG only)
  confidence?: number;      // 0-1 (face scan)
  snrDb?: number;           // pulse SNR in dB (face scan)
  durationS?: number;       // seconds from scan start to this reading
}

const KEY = "vitalsync.scans.v1";
const PROFILE_KEY = "vitalsync.profile.v1";
const MAX_RECORDS = 500;
const EMPTY: ScanRecord[] = [];

// ── scans ──
let list: ScanRecord[] = EMPTY;
let loaded = false;
const listeners = new Set<() => void>();

const isRecord = (r: unknown): r is ScanRecord => {
  const x = r as Partial<ScanRecord> | null;
  return !!x && typeof x.id === "string" && Number.isFinite(x.ts) && Number.isFinite(x.bpm) && Number.isFinite(x.bpmRaw)
    && (x.source === "face" || x.source === "contact-ppg");
};

function load() {
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    list = Array.isArray(parsed) ? parsed.filter(isRecord).sort((a, b) => a.ts - b.ts) : EMPTY;
  } catch {
    // Corrupt JSON or storage blocked: keep whatever is already in memory for this session.
  }
}

function emit() {
  listeners.forEach((l) => l());
}

function ensureLoaded() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  load();
  // Another tab saved or cleared scans.
  window.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) {
      load();
      emit();
    }
  });
}

function persist(next: ScanRecord[]) {
  list = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or quota: the data still lives in memory until the tab closes.
  }
  emit();
}

function subscribe(cb: () => void) {
  ensureLoaded();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

const getSnapshot = () => {
  ensureLoaded();
  return list;
};
const getServerSnapshot = () => EMPTY;

/** All saved scans, oldest first. Empty during server render and the first client render. */
export function useScans(): ScanRecord[] {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** False until the browser has hydrated, so pages can tell "loading" from "no scans yet". */
export function useHydrated(): boolean {
  return useSyncExternalStore(() => () => {}, () => true, () => false);
}

/** Insert a scan, or update it in place (same id) as the reading refines. The first `ts` is kept. */
export function upsertScan(rec: ScanRecord) {
  ensureLoaded();
  const i = list.findIndex((r) => r.id === rec.id);
  let next: ScanRecord[];
  if (i >= 0) {
    next = list.slice();
    next[i] = { ...rec, ts: list[i].ts };
  } else {
    next = [...list, rec].sort((a, b) => a.ts - b.ts);
  }
  persist(next.slice(-MAX_RECORDS));
}

export function clearScans() {
  ensureLoaded();
  persist([]);
}

export function newScanId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// ── profile (name entered at sign-up; there is no real account system) ──
const profileListeners = new Set<() => void>();

export function setProfileName(name: string) {
  try {
    window.localStorage.setItem(PROFILE_KEY, JSON.stringify({ name: name.trim() }));
  } catch {
    /* ignore */
  }
  profileListeners.forEach((l) => l());
}

function readProfileName(): string {
  try {
    const raw = window.localStorage.getItem(PROFILE_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return typeof v?.name === "string" ? v.name : "";
  } catch {
    return "";
  }
}

export function useProfileName(): string {
  return useSyncExternalStore(
    (cb) => {
      profileListeners.add(cb);
      window.addEventListener("storage", cb);
      return () => {
        profileListeners.delete(cb);
        window.removeEventListener("storage", cb);
      };
    },
    readProfileName,
    () => "",
  );
}

// ── derived views (pure; computed from the saved scans only) ──

/** Clinical resting range: this labels a reading, independently of the app's reporting limits. */
export function classify(rec: ScanRecord): "Normal" | "Elevated HR" | "Low HR" {
  if (rec.bpmRaw > 100) return "Elevated HR";
  if (rec.bpmRaw < 60) return "Low HR";
  return "Normal";
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);

export interface Bucket {
  label: string;
  hr: number | null;      // mean reported heart rate, null when there are no scans in the bucket
  hrv: number | null;     // mean RMSSD (contact PPG scans only)
  scans: number;
}

function bucketOf(label: string, recs: ScanRecord[]): Bucket {
  return {
    label,
    hr: round1(mean(recs.map((r) => r.bpm))),
    hrv: round1(mean(recs.filter((r) => r.hrv !== undefined).map((r) => r.hrv as number))),
    scans: recs.length,
  };
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** The last 7 calendar days, oldest first, ending today. */
export function weeklyBuckets(scans: ScanRecord[], now = new Date()): Bucket[] {
  const today = startOfDay(now);
  return Array.from({ length: 7 }, (_, k) => {
    const day = new Date(today);
    day.setDate(today.getDate() - (6 - k));
    const next = new Date(day);
    next.setDate(day.getDate() + 1);
    const recs = scans.filter((r) => r.ts >= day.getTime() && r.ts < next.getTime());
    return bucketOf(day.toLocaleDateString(undefined, { weekday: "short", day: "numeric" }), recs);
  });
}

/** Jan..Dec of the current year. */
export function monthlyBuckets(scans: ScanRecord[], now = new Date()): Bucket[] {
  const year = now.getFullYear();
  return Array.from({ length: 12 }, (_, m) => {
    const recs = scans.filter((r) => {
      const d = new Date(r.ts);
      return d.getFullYear() === year && d.getMonth() === m;
    });
    return bucketOf(new Date(year, m, 1).toLocaleDateString(undefined, { month: "short" }), recs);
  });
}

/** One bucket per calendar year, from the first scan to now. */
export function yearlyBuckets(scans: ScanRecord[], now = new Date()): Bucket[] {
  if (!scans.length) return [];
  const first = new Date(scans[0].ts).getFullYear();
  return Array.from({ length: now.getFullYear() - first + 1 }, (_, k) => {
    const year = first + k;
    return bucketOf(String(year), scans.filter((r) => new Date(r.ts).getFullYear() === year));
  });
}

export function latest(scans: ScanRecord[], pick?: (r: ScanRecord) => boolean): ScanRecord | undefined {
  for (let i = scans.length - 1; i >= 0; i--) if (!pick || pick(scans[i])) return scans[i];
  return undefined;
}

export function timeAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
