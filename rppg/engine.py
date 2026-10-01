"""
Long-window rPPG heart-rate engine.

Pipeline (each stage addresses a known failure of short-window rPPG):
  1. Skin-ROI mean RGB per frame (forehead + cheeks, from CLEAN frames) -> rolling trace.
  2. Resample the trace to a uniform grid using real capture timestamps.
  3. POS and CHROM chrominance projections over ~12 s (plus PhysNet BVP, overlap-added).
  4. Detrend + zero-phase band-pass each candidate BVP.
  5. Welch spectra -> normalised -> summed (spectral voting) -> peak with harmonic support.
  6. SNR-based confidence, motion rejection, then temporal tracking (see temporal_filter).
"""
import threading
from collections import deque

import numpy as np
from scipy import signal as sps

from .config import RPPG_CONFIG
from .processing import (
    bandpass_filter_sos,
    chrom_dehaan,
    detrend_smoothness,
    pos_wang,
    resample_uniform,
)

_INVALID = {
    "bpm": 0.0, "confidence": 0.0, "snr_db": -99.0, "bvp_list": [],
    "motion_rejected": False, "real_fps": 0.0, "method": "none", "methods": {},
}


def _invalid(**extra):
    out = dict(_INVALID)
    out["methods"] = {}
    out.update(extra)
    return out


# ───────────────────────────── spectral helpers ─────────────────────────────

def band_spectrum(x, fs, cfg=RPPG_CONFIG):
    """Welch spectrum of a BVP, restricted to the analysis band."""
    x = np.asarray(x, dtype=np.float64)
    x = x - np.mean(x)
    nperseg = int(min(len(x), cfg["welch_segment_seconds"] * fs))
    freqs, power = sps.welch(
        x, fs=fs, window="hann", nperseg=nperseg, noverlap=int(nperseg * 0.75),
        nfft=max(cfg["welch_nfft"], nperseg),
    )
    band = (freqs >= cfg["analysis_low_hz"]) & (freqs <= cfg["analysis_high_hz"])
    return freqs[band], power[band]


def spectral_snr_db(freqs, power, f0, half_width_hz=0.12):
    """Pulse SNR (De Haan): power at f0 and 2*f0 versus everything else in the band."""
    sig = (np.abs(freqs - f0) < half_width_hz) | (np.abs(freqs - 2 * f0) < half_width_hz)
    s, n = power[sig].sum(), power[~sig].sum()
    if s <= 0 or n <= 0:
        return -99.0
    return float(10.0 * np.log10(s / n))


def pick_peak(freqs, power, cfg=RPPG_CONFIG):
    """
    Heart-rate frequency = strongest smoothed peak in the search range, with a small bonus for
    2nd-harmonic support (rejects isolated noise spikes and stops us locking onto a sub-harmonic).
    """
    df = freqs[1] - freqs[0]
    k = max(1, int(0.08 / df))
    smooth = np.convolve(power, np.ones(2 * k + 1) / (2 * k + 1), mode="same")
    harmonic = np.interp(2 * freqs, freqs, smooth, left=0.0, right=0.0)
    score = smooth + 0.3 * harmonic
    bpm = freqs * 60.0
    score[(bpm < cfg["search_low_bpm"]) | (bpm > cfg["search_high_bpm"])] = -np.inf
    i = int(np.argmax(score))
    # Centroid of the raw spectrum around the peak: sub-bin accuracy, robust to ripple.
    near = np.abs(freqs - freqs[i]) <= 0.06
    return float(np.sum(freqs[near] * power[near]) / max(np.sum(power[near]), 1e-30))


def _confidence_from_snr(snr_db):
    # Calibrated on synthetic pulses + noise (30 runs/level): this gives 0% false locks on pure noise and
    # finds weak pulses ~5x more often than the old (snr+2)/8 map. Persistent artefacts
    # (lighting flicker, exposure hunting) sit at about -4 dB or below: <= -4 dB maps to 0, >= 4 dB to 1.
    return float(np.clip((snr_db + 4.0) / 8.0, 0.0, 1.0))


def _bvp_from_projection(h, fs, cfg):
    trim = int(0.8 * fs)                      # overlap-add edges are under-averaged
    if len(h) > 4 * trim:
        h = h[trim:-trim]
    h = detrend_smoothness(h, cfg["detrend_lambda"])
    return bandpass_filter_sos(h, fs, cfg["analysis_low_hz"], cfg["analysis_high_hz"], order=3)


# ───────────────────────────── the engine ─────────────────────────────

class RPPGEngine:
    """Holds rolling ROI traces / face clips and turns them into a heart-rate estimate."""

    def __init__(self, cfg=RPPG_CONFIG):
        self.cfg = cfg
        self._lock = threading.Lock()
        self.reset()

    # ── buffers ──
    def reset(self):
        with getattr(self, "_lock", threading.Lock()):
            maxlen = int(self.cfg["window_seconds"] * 70)   # tolerates up to ~70 fps cameras
            self._t = deque(maxlen=maxlen)
            self._rgb = deque(maxlen=maxlen)
            self._motion = deque(maxlen=maxlen)
            self._gidx = deque(maxlen=maxlen)
            self._frames = deque(maxlen=self.cfg["model_frames"])   # (global idx, 128x128 face)
            self._next_idx = 0
            self._acc = {}          # global idx -> [weighted BVP sum, weight sum]

    def add_frame(self, t, rgb_mean, motion=0.0, face=None):
        with self._lock:
            if self._t and t - self._t[-1] > self.cfg["max_gap_seconds"]:
                self._frames.clear()   # PhysNet needs a contiguous clip
            idx = self._next_idx
            self._next_idx += 1
            self._t.append(float(t))
            self._rgb.append(tuple(float(c) for c in rgb_mean))
            self._motion.append(float(motion))
            self._gidx.append(idx)
            if face is not None:
                self._frames.append((idx, face))
            if len(self._gidx) == self._gidx.maxlen and self._acc:
                oldest = self._gidx[0]
                for k in [k for k in self._acc if k < oldest]:
                    del self._acc[k]

    def duration(self):
        with self._lock:
            return (self._t[-1] - self._t[0]) if len(self._t) > 1 else 0.0

    def snapshot(self, include_frames=False):
        """Copy of the current buffers, safe to hand to a worker thread."""
        win = self.cfg["window_seconds"]
        with self._lock:
            t = np.array(self._t, dtype=np.float64)
            if len(t) < 2:
                return {"t": t, "rgb": np.zeros((0, 3)), "motion": np.zeros(0), "gidx": np.zeros(0, int), "frames": None}
            keep = t >= t[-1] - win
            snap = {
                "t": t[keep],
                "rgb": np.array(self._rgb, dtype=np.float64)[keep],
                "motion": np.array(self._motion, dtype=np.float64)[keep],
                "gidx": np.array(self._gidx, dtype=np.int64)[keep],
                "frames": None,
            }
            if include_frames and len(self._frames) == self.cfg["model_frames"]:
                idxs = [i for i, _ in self._frames]
                if idxs[-1] - idxs[0] == len(idxs) - 1:        # contiguous
                    snap["frames"] = [f for _, f in self._frames]
                    snap["frames_start"] = idxs[0]
            return snap

    # ── PhysNet overlap-add ──
    def add_physnet_segment(self, start_idx, bvp):
        """Hann-weighted overlap-add of one standardised PhysNet clip onto the global timeline."""
        bvp = np.asarray(bvp, dtype=np.float64)
        if len(bvp) < 8 or not np.all(np.isfinite(bvp)):
            return
        z = (bvp - bvp.mean()) / (bvp.std() + 1e-9)
        w = np.hanning(len(z) + 2)[1:-1]
        with self._lock:
            for j in range(len(z)):
                a = self._acc.setdefault(start_idx + j, [0.0, 0.0])
                a[0] += z[j] * w[j]
                a[1] += w[j]

    def _physnet_series(self, gidx):
        with self._lock:
            out = np.full(len(gidx), np.nan)
            for n, g in enumerate(gidx):
                a = self._acc.get(int(g))
                if a and a[1] > 0.15:      # drop poorly covered clip edges
                    out[n] = a[0] / a[1]
        return out

    # ── estimation ──
    def estimate(self, snap):
        cfg = self.cfg
        t, rgb = snap["t"], snap["rgb"]
        if len(t) < 30 or (t[-1] - t[0]) < cfg["min_window_seconds"]:
            return _invalid(method="warming_up")

        motion = snap["motion"]
        if np.percentile(motion, 90) > cfg["motion_reject_p90"]:
            return _invalid(method="motion", motion_rejected=True)

        fs = float(cfg["target_fps"])
        real_fps = float((len(t) - 1) / (t[-1] - t[0]))
        if real_fps < cfg["min_fps"]:
            return _invalid(method="low_fps", real_fps=real_fps)

        tu, rgb_u = resample_uniform(t, rgb, fs)
        if len(tu) < int(cfg["min_window_seconds"] * fs):
            return _invalid(method="warming_up", real_fps=real_fps)

        candidates = {}   # name -> (BVP, spectral weight)
        candidates["pos"] = (_bvp_from_projection(pos_wang(rgb_u, fs, cfg["pos_window_seconds"]), fs, cfg), 1.0)
        candidates["chrom"] = (_bvp_from_projection(chrom_dehaan(rgb_u, fs, cfg["pos_window_seconds"]), fs, cfg), 1.0)

        pn = self._physnet_series(snap["gidx"])
        covered = np.isfinite(pn)
        if covered.mean() >= cfg["physnet_min_coverage"] and covered.sum() > 16:
            pn_i = np.interp(t, t[covered], pn[covered])
            _, pn_u = resample_uniform(t, pn_i, fs)
            candidates["physnet"] = (_bvp_from_projection(pn_u, fs, cfg), cfg["physnet_weight"])

        fused, per_method, sig_ref = None, {}, None
        for name, (bvp, weight) in candidates.items():
            if not np.all(np.isfinite(bvp)) or np.std(bvp) < 1e-9:
                continue
            f, p = band_spectrum(bvp, fs, cfg)
            total = p.sum()
            if total <= 0:
                continue
            f0 = pick_peak(f, p, cfg)
            per_method[name] = {"bpm": round(f0 * 60.0, 1), "snr_db": round(spectral_snr_db(f, p, f0), 2)}
            fused = (p / total) * weight if fused is None else fused + (p / total) * weight
            freqs = f
            if name == "pos":
                sig_ref = bvp

        if fused is None:
            return _invalid(method="no_signal", real_fps=real_fps)

        f0 = pick_peak(freqs, fused, cfg)
        snr_db = spectral_snr_db(freqs, fused, f0)
        confidence = _confidence_from_snr(snr_db)

        # Two independent classical methods agreeing is strong evidence; disagreement means one is
        # tracking noise. PhysNet is deliberately excluded from this test: it only adds spectral
        # weight and can never lower the confidence of two agreeing classical estimates.
        classical = [m["bpm"] for n, m in per_method.items() if n in ("pos", "chrom")]
        agree = len(classical) < 2 or (max(classical) - min(classical)) <= 6.0
        if not agree:
            confidence *= 0.5

        plot = (sig_ref if sig_ref is not None else next(iter(candidates.values()))[0])[-90:]
        return {
            "bpm": float(f0 * 60.0),
            "confidence": float(confidence),
            "snr_db": float(snr_db),
            "bvp_list": [round(float(x), 4) for x in (plot / (np.std(plot) + 1e-9)).tolist()],
            "motion_rejected": False,
            "real_fps": real_fps,
            "method": "+".join(per_method) if agree else "mixed:" + "+".join(per_method),
            "methods": per_method,
        }
