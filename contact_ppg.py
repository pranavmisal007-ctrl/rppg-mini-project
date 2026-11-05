"""
Contact (fingertip) PPG analysis.

The browser films a fingertip lit by the phone's flash and streams, for a rolling window, the mean
red / green / blue level of every camera frame together with the frame's capture time. This module
turns that window into heart rate, HRV (RMSSD) and breathing rate.

Why it is built this way (all of these were real failure modes of the previous HeartPy version):
  * Camera frames do not arrive on a clean clock. Samples are resampled onto a uniform grid using
    their real timestamps before any filtering, otherwise timing jitter becomes broadband noise.
  * The red channel clips on bright phones (255 = no pulse left) and the green channel is weak on
    others. Every channel is scored and the best unclipped one wins.
  * Rate comes from two independent estimators (harmonic-summed spectrum and beat-to-beat peak
    timing). They must agree for a reading to be trusted, which is what rejects noise, a finger
    that is moving, and a lens with no finger on it.
  * A short window is noisy, so a small tracker smooths the stream of window estimates and only
    declares the reading "stable" once several consecutive windows agree.

Only numpy and scipy are required.
"""
from __future__ import annotations

import math
from collections import deque

import numpy as np
from scipy import signal as sps

# ── tunables ────────────────────────────────────────────────────────────────────────────────────
HR_LO_HZ, HR_HI_HZ = 0.7, 3.2          # 42 .. 192 bpm search band
MIN_SECONDS = 6.0                       # first estimate once this much signal is available
MAX_SECONDS = 30.0                      # only the newest 30 s are analysed
MIN_NATIVE_FPS = 10.0
SNR_ACCEPT_DB = 8.0                     # spectral SNR needed to trust a window (noise-only tops out ~7)
MIN_CONSISTENCY = 0.7                   # fraction of beat intervals that must be physiologically plausible
SATURATED_LEVEL = 250.0                 # 8-bit level treated as clipped
MAX_SATURATED_FRACTION = 0.15
MAX_MASKED_FRACTION = 0.45             # more motion-corrupted signal than this: ask the user to hold still
MIN_RED_GREEN_RATIO = 1.5               # a fingertip lit by the flash is strongly red; a room scene is not
MIN_RED_LEVEL = 60.0
MIN_BEAT_CORRELATION = 0.75            # beat shape vs. average beat
HRV_MIN_QUALITY = 0.45                  # beat timing must be clean for RMSSD to mean anything
RESP_MIN_SECONDS = 14.0                 # breathing needs a few breath cycles

MSG_POOR = "Poor signal. Cover the camera lens and flash fully with your fingertip and hold still."
MSG_SATURATED = "Image is washed out. Press a little more lightly, or move your finger slightly off the flash."


def _finite(value, digits=2) -> float:
    try:
        value = float(value)
    except (TypeError, ValueError):
        return 0.0
    return round(value, digits) if math.isfinite(value) else 0.0


# ── low level helpers ───────────────────────────────────────────────────────────────────────────
def _bandpass(x: np.ndarray, fs: float, lo: float, hi: float, order: int = 2) -> np.ndarray:
    nyq = fs / 2.0
    hi = min(hi, 0.95 * nyq)
    sos = sps.butter(order, [lo / nyq, hi / nyq], btype="band", output="sos")
    return sps.sosfiltfilt(sos, x)


def _robust_sigma(x: np.ndarray) -> float:
    return 1.4826 * float(np.median(np.abs(x - np.median(x)))) + 1e-12


def _soft_clip_bursts(y: np.ndarray, fs: float) -> np.ndarray:
    """Tame motion bursts: shrink stretches whose local RMS is far above the typical RMS."""
    win = max(3, int(1.5 * fs))
    local = np.sqrt(np.convolve(y * y, np.ones(win) / win, mode="same")) + 1e-12
    typical = float(np.median(local))
    gain = np.minimum(1.0, 2.5 * typical / local)
    y = y * gain
    s = _robust_sigma(y)
    return np.clip(y, -6.0 * s, 6.0 * s)


def _resample_uniform(t: np.ndarray, x: np.ndarray, fs: float) -> np.ndarray:
    grid = np.arange(t[0], t[-1], 1.0 / fs)
    return np.interp(grid, t, x)


def _parabolic(y: np.ndarray, i: int) -> float:
    """Sub-sample offset of a local maximum at index i (in samples, -0.5..0.5)."""
    if i <= 0 or i >= len(y) - 1:
        return 0.0
    a, b, c = y[i - 1], y[i], y[i + 1]
    d = a - 2 * b + c
    return 0.0 if abs(d) < 1e-12 else float(np.clip(0.5 * (a - c) / d, -0.5, 0.5))


def _power_spectrum(y: np.ndarray, fs: float, df: float = 0.004):
    n = len(y)
    nfft = 1 << int(math.ceil(math.log2(max(n, fs / df))))
    w = np.hanning(n)
    spec = np.abs(np.fft.rfft((y - y.mean()) * w, nfft)) ** 2
    return np.fft.rfftfreq(nfft, 1.0 / fs), spec


def _artifact_mask(y: np.ndarray, fs: float):
    """1.0 where the signal is usable, ~0 around motion bursts (local energy far above typical)."""
    win = max(3, int(0.5 * fs))
    local = np.sqrt(np.convolve(y * y, np.ones(win) / win, mode="same"))
    ref = float(np.median(local)) + 1e-12
    bad = local > 2.8 * ref
    grow = max(1, int(0.3 * fs))
    bad = np.convolve(bad.astype(float), np.ones(2 * grow + 1), mode="same") > 0
    mask = 1.0 - bad.astype(float)
    taper = max(3, int(0.2 * fs))
    mask = np.convolve(mask, np.ones(taper) / taper, mode="same")
    return mask, float(bad.mean())


# ── per-channel analysis ────────────────────────────────────────────────────────────────────────
def _spectral_rate(y: np.ndarray, fs: float):
    """Harmonic-summed spectral peak. Returns (f0_hz, snr_db) or None."""
    freqs, p = _power_spectrum(y, fs)
    df = freqs[1] - freqs[0]
    duration = len(y) / fs
    band = (freqs >= HR_LO_HZ) & (freqs <= HR_HI_HZ)
    if not band.any():
        return None

    # S(f) = P(f) + 0.5 P(2f): prefers the fundamental over its (often strong) second harmonic.
    idx = np.where(band)[0]
    harm = np.minimum(idx * 2, len(p) - 1)
    score = p[idx] + 0.5 * p[harm]
    k = int(idx[int(np.argmax(score))])
    f0 = float(freqs[k] + _parabolic(p, k) * df)

    hw = max(0.12, 2.0 / duration)                         # Hann main lobe half-width
    sig_mask = (np.abs(freqs - f0) <= hw) | (np.abs(freqs - 2 * f0) <= hw)
    noise_band = (freqs >= 0.55) & (freqs <= 4.0) & ~sig_mask
    if not noise_band.any():
        return None
    sig_power = float(p[sig_mask & (freqs <= 4.5)].sum())
    # Median is robust to stray peaks; /ln2 turns the median of an exponential into its mean.
    density = float(np.median(p[noise_band])) / math.log(2)
    noise_power = density * float((sig_mask & (freqs <= 4.5)).sum())
    if noise_power <= 0 or sig_power <= 0:
        return None
    return f0, 10.0 * math.log10(sig_power / noise_power)


def _align_to_template(yp: np.ndarray, fs: float, idx: np.ndarray, period: float):
    """
    Sub-sample beat times by aligning every beat's waveform to the average beat (cross-correlation
    on a 4x upsampled signal, linear trend removed per beat). A bare peak position slides around
    with baseline drift and noise; the whole-beat shape does not, which is what makes beat-to-beat
    intervals (HRV) usable at 30 fps.  Returns (times_s, correlation_with_template) per beat; beats
    too close to the edge to align get correlation 0.
    """
    up = 4
    fine = sps.resample_poly(yp, up, 1)
    fsu = fs * up
    half = int(0.5 * period * up)                         # half a period either side of the beat
    reach = int(0.2 * period * up)                        # maximum shift searched
    centres = np.array([int(i) * up for i in idx])
    ok = (centres - half - reach >= 0) & (centres + half + reach < len(fine))
    times = idx / fs
    corr = np.zeros(len(idx))
    if ok.sum() < 4:
        return times, np.where(ok, 0.5, 0.0)
    ramp = np.linspace(-1, 1, 2 * half + 1)

    def seg(c, d):
        a = fine[c + d - half: c + d + half + 1]
        return a - (a.mean() + ramp * 0.5 * (a[-1] - a[0]))   # remove mean + linear trend

    shifts = np.zeros(len(idx))
    for _ in range(2):                                    # build template, align, rebuild
        template = np.mean([seg(c, int(round(shifts[n]))) for n, c in enumerate(centres) if ok[n]], axis=0)
        tn = np.linalg.norm(template) + 1e-12
        for n, c in enumerate(centres):
            if not ok[n]:
                continue
            scores = np.array([float(seg(c, d) @ template) / (np.linalg.norm(seg(c, d)) * tn + 1e-12)
                               for d in range(-reach, reach + 1)])
            k = int(np.argmax(scores))
            frac = _parabolic(scores, k) if 0 < k < len(scores) - 1 else 0.0
            shifts[n] = k - reach + frac
            corr[n] = scores[k]
    times = np.where(ok, (centres + shifts) / fsu, times)
    return times, corr


def _beats(y_raw: np.ndarray, fs: float, f0: float, mask: np.ndarray):
    """Detect beats. Returns (beat_times_s, peak_heights, y_peak)."""
    lo = max(0.6, 0.65 * f0)
    hi = min(3.8, 2.0 * f0 + 0.4)
    yp = _bandpass(y_raw, fs, lo, hi)
    yp = _soft_clip_bursts(yp, fs) * mask
    distance = max(1, int(0.6 * fs / f0))
    idx, _ = sps.find_peaks(yp, distance=distance, prominence=0.35 * np.std(yp))
    edge = int(0.4 * fs)                                   # filter edge effects
    idx = idx[(idx > edge) & (idx < len(yp) - edge)]
    heights = yp[idx]
    if len(idx) >= 5:
        times, corr = _align_to_template(yp, fs, idx, fs / f0)
        good = corr >= MIN_BEAT_CORRELATION                # drop beats that don't look like a pulse
        times, heights = times[good], heights[good]
    else:
        times = np.array([(i + _parabolic(yp, int(i))) / fs for i in idx])
    return times, heights, yp


def _clean_intervals(times: np.ndarray):
    """Beat times -> (valid_ibi_s array, validity-of-each-interval mask, consistency)."""
    if len(times) < 3:
        return np.array([]), np.array([], dtype=bool), 0.0
    ibi = np.diff(times)
    med = float(np.median(ibi))
    valid = (ibi > 0.3) & (ibi < 1.5) & (np.abs(ibi - med) < 0.25 * med)
    return ibi, valid, float(valid.mean())


def _analyse_channel(name: str, x: np.ndarray, fs: float, saturated_fraction: float):
    mean = float(np.mean(x))
    if mean <= 1e-9 or not np.isfinite(mean):
        return None
    ac = x / mean - 1.0                                    # fractional change: removes gain/brightness
    y = _bandpass(ac, fs, 0.55, 4.0)
    if np.std(y) < 1e-9:
        return None
    mask, masked_fraction = _artifact_mask(y, fs)
    if masked_fraction > MAX_MASKED_FRACTION:
        return None
    y = _soft_clip_bursts(y, fs) * mask

    est = _spectral_rate(y, fs)
    if est is None:
        return None
    f0, snr_db = est
    times, heights, yp = _beats(ac, fs, f0, mask)
    ibi, valid, consistency = _clean_intervals(times)

    bpm_fft = 60.0 * f0
    bpm_peak = 60.0 / float(np.median(ibi[valid])) if valid.sum() >= 4 else 0.0

    penalty = 1.0 - min(1.0, saturated_fraction / MAX_SATURATED_FRACTION) * 0.5
    quality = (float(np.clip((snr_db - 4.0) / 10.0, 0.0, 1.0)) * (0.4 + 0.6 * consistency)
               * penalty * (1.0 - masked_fraction))
    return {
        "name": name, "ac": ac, "yp": yp, "f0": f0, "snr_db": snr_db, "bpm_fft": bpm_fft,
        "bpm_peak": bpm_peak, "times": times, "heights": heights, "ibi": ibi, "valid": valid,
        "consistency": consistency, "quality": quality, "saturated_fraction": saturated_fraction,
        "masked_fraction": masked_fraction,
    }


def _breathing_rate(ch: dict, fs: float) -> float:
    """Breaths/min from three respiratory modulations of the pulse; 0 when there is no clear one."""
    ac = ch["ac"]
    if len(ac) / fs < RESP_MIN_SECONDS:
        return 0.0
    fs_r = 4.0
    lo, hi = 0.1, 0.5
    grid_len = int(len(ac) / fs * fs_r)
    spectra = []

    def add(series_t, series_v):
        if len(series_t) < 6:
            return
        grid = np.arange(series_t[0], series_t[-1], 1.0 / fs_r)
        if len(grid) < RESP_MIN_SECONDS * fs_r * 0.6:
            return
        v = np.interp(grid, series_t, series_v)
        v = v - np.polyval(np.polyfit(grid, v, 1), grid)          # drop linear trend
        v = _bandpass(v, fs_r, lo, hi, order=2)
        freqs, p = _power_spectrum(v, fs_r, df=0.005)
        m = (freqs >= lo) & (freqs <= hi)
        total = p[m].sum()
        if total > 0:
            spectra.append((freqs[m], p[m] / total))

    # 1) baseline wander of the pulse signal
    t_ac = np.arange(len(ac)) / fs
    base = _bandpass(ac, fs, 0.05, 0.6, order=2)
    add(t_ac[::int(fs / fs_r) or 1], base[::int(fs / fs_r) or 1])
    # 2) pulse amplitude, 3) beat interval (respiratory sinus arrhythmia)
    times, heights = ch["times"], ch["heights"]
    if len(times) >= 8:
        add(times, heights)
        valid = ch["valid"]
        ibi_t = times[1:][valid]
        if len(ibi_t) >= 8:
            add(ibi_t, ch["ibi"][valid])

    if not spectra:
        return 0.0
    freqs = spectra[0][0]
    fused = np.zeros_like(freqs)
    for f, p in spectra:
        fused += np.interp(freqs, f, p)
    fused /= len(spectra)
    k = int(np.argmax(fused))
    if k in (0, len(fused) - 1) or fused[k] < 2.5 * float(np.median(fused)):
        return 0.0
    return _finite(60.0 * freqs[k], 1)


# ── public API ──────────────────────────────────────────────────────────────────────────────────
def _error(code: str, message: str, **extra) -> dict:
    return {"status": "error", "code": code, "message": message, **extra}


def analyze(payload: dict) -> dict:
    """
    payload: {"t": [s...], "r": [...], "g": [...], "b": [...]}    channel means in 0..255, t seconds
        or:  {"samples": [...], "sample_rate": hz}                 legacy single-channel brightness
    Never raises.
    """
    try:
        return _analyze(payload)
    except Exception as exc:                                # pragma: no cover - defensive
        import traceback
        print(f"Contact PPG analysis error: {exc}", traceback.format_exc())
        return _error("internal", MSG_POOR)


def _analyze(payload) -> dict:
    if not isinstance(payload, dict):
        return _error("bad_input", "Invalid data.")

    channels: dict[str, np.ndarray] = {}
    try:
        if "t" in payload:
            t = np.asarray(payload["t"], dtype=float)
            for name in ("r", "g", "b"):
                if name in payload:
                    channels[name] = np.asarray(payload[name], dtype=float)
        else:
            x = np.asarray(payload.get("samples", []), dtype=float)
            rate = float(payload.get("sample_rate", 30.0))
            if not math.isfinite(rate) or rate <= 0:
                return _error("bad_input", "Invalid data.")
            t = np.arange(len(x)) / rate
            channels["lum"] = x
    except (TypeError, ValueError):
        return _error("bad_input", "Invalid data.")

    if not channels or t.ndim != 1 or any(c.shape != t.shape for c in channels.values()):
        return _error("bad_input", "Invalid data.")
    if not np.all(np.isfinite(t)) or any(not np.all(np.isfinite(c)) for c in channels.values()):
        return _error("bad_input", "Invalid data.")
    if len(t) > 3000:
        t, channels = t[-3000:], {k: v[-3000:] for k, v in channels.items()}

    # Strictly increasing time axis (sort + drop duplicates).
    order = np.argsort(t, kind="stable")
    t = t[order]
    keep = np.concatenate(([True], np.diff(t) > 1e-4))
    t = t[keep]
    channels = {k: v[order][keep] for k, v in channels.items()}

    # Newest MAX_SECONDS only.
    if len(t) > 1 and t[-1] - t[0] > MAX_SECONDS:
        m = t >= t[-1] - MAX_SECONDS
        t, channels = t[m], {k: v[m] for k, v in channels.items()}

    duration = float(t[-1] - t[0]) if len(t) > 1 else 0.0
    if len(t) < 8 or duration < MIN_SECONDS:
        return {"status": "waiting", "message": "Collecting data... keep your finger still",
                "progress": round(min(1.0, duration / MIN_SECONDS), 2)}

    native = (len(t) - 1) / duration
    if native < MIN_NATIVE_FPS:
        return _error("low_fps", "Camera frame rate is too low to measure. Try better lighting.")

    fs = 60.0 if native >= 50 else 30.0
    absolute = "t" in payload                               # 0..255 levels, so clipping is detectable

    if absolute and "r" in channels and "g" in channels:
        red, green = float(np.mean(channels["r"])), float(np.mean(channels["g"]))
        if red < MIN_RED_LEVEL or red < MIN_RED_GREEN_RATIO * green:
            return _error("no_finger", "No finger detected. Cover the rear camera lens AND the flash with your fingertip.")
    analysed = []
    worst_saturation = 0.0
    for name, x in channels.items():
        sat = float(np.mean(x >= SATURATED_LEVEL)) if absolute else 0.0
        worst_saturation = max(worst_saturation, sat)
        if sat > MAX_SATURATED_FRACTION:
            continue
        # A channel that never moves (flat) or is nearly black carries nothing.
        if absolute and float(np.mean(x)) < 8.0:
            continue
        res = _analyse_channel(name, _resample_uniform(t, x, fs), fs, sat)
        if res is not None:
            analysed.append(res)

    if not analysed:
        if worst_saturation > MAX_SATURATED_FRACTION:
            return _error("saturated", MSG_SATURATED)
        return _error("no_signal", MSG_POOR)

    best = max(analysed, key=lambda c: c["quality"])
    if best["snr_db"] < SNR_ACCEPT_DB or best["consistency"] < MIN_CONSISTENCY or best["bpm_peak"] <= 0:
        return _error("poor_quality", MSG_POOR, snr_db=_finite(best["snr_db"]))

    agree = abs(best["bpm_peak"] - best["bpm_fft"]) <= max(4.0, 0.06 * best["bpm_fft"])
    if not agree:
        # Two independent estimators disagree: noise, motion, or a second harmonic. Don't guess.
        return _error("poor_quality", MSG_POOR, snr_db=_finite(best["snr_db"]))
    bpm = 0.5 * (best["bpm_peak"] + best["bpm_fft"])
    if not 40.0 <= bpm <= 190.0:
        return _error("poor_quality", MSG_POOR)

    # HRV from consecutive valid intervals only.
    ibi, valid = best["ibi"], best["valid"]
    pair = valid[1:] & valid[:-1]
    hrv = 0.0
    if pair.sum() >= 8 and best["quality"] >= HRV_MIN_QUALITY:
        diffs = np.diff(ibi)[pair]
        hrv = 1000.0 * math.sqrt(float(np.mean(diffs ** 2)))

    return {
        "status": "success",
        "bpm": _finite(bpm, 1),
        "hrv_rmssd": _finite(hrv, 1),
        "breathing_rate": _breathing_rate(best, fs),
        "quality": _finite(best["quality"], 2),
        "snr_db": _finite(best["snr_db"], 1),
        "channel": best["name"],
        "beats": int(len(best["times"])),
        "duration_s": _finite(duration, 1),
    }


class PPGTracker:
    """Smooths the stream of per-window results for one client."""

    HISTORY = 12
    JUMP_BPM = 12.0
    JUMPS_TO_ACCEPT = 3

    def __init__(self):
        self._hist: deque = deque(maxlen=self.HISTORY)       # (bpm, weight)
        self._hrv: deque = deque(maxlen=self.HISTORY)
        self._resp: deque = deque(maxlen=self.HISTORY)
        self._jumps = 0

    def reset(self):
        self._hist.clear(); self._hrv.clear(); self._resp.clear(); self._jumps = 0

    @staticmethod
    def _wmedian(pairs):
        pairs = sorted(pairs)
        total = sum(w for _, w in pairs)
        acc = 0.0
        for v, w in pairs:
            acc += w
            if acc >= total / 2:
                return v
        return pairs[-1][0]

    def update(self, result: dict) -> dict:
        if result.get("status") != "success":
            # A bad window is skipped, not fatal: keep history, but don't show stale numbers as live
            # once the signal has been bad for a while.
            self._jumps = 0
            result = dict(result)
            result["tracking"] = len(self._hist) > 0
            return result

        bpm = result["bpm"]
        if self._hist:
            current = self._wmedian(list(self._hist))
            if abs(bpm - current) > self.JUMP_BPM:
                self._jumps += 1
                if self._jumps < self.JUMPS_TO_ACCEPT:
                    out = dict(result)
                    out.update(bpm=_finite(current, 1), bpm_raw=bpm, holding=True, stable=False)
                    return out
                self._hist.clear(); self._hrv.clear(); self._resp.clear()   # genuine change of rate
            self._jumps = 0
        else:
            self._jumps = 0

        self._hist.append((bpm, max(0.05, result["quality"])))
        if result["hrv_rmssd"] > 0:
            self._hrv.append((result["hrv_rmssd"], max(0.05, result["quality"])))
        if result["breathing_rate"] > 0:
            self._resp.append((result["breathing_rate"], max(0.05, result["quality"])))

        smooth = self._wmedian(list(self._hist))
        recent = [v for v, _ in list(self._hist)[-5:]]
        stable = len(recent) >= 5 and (max(recent) - min(recent)) <= 4.0
        out = dict(result)
        out.update(
            bpm=_finite(smooth, 1),
            bpm_raw=result["bpm"],
            hrv_rmssd=_finite(self._wmedian(list(self._hrv)), 1) if self._hrv else 0.0,
            breathing_rate=_finite(self._wmedian(list(self._resp)), 1) if self._resp else 0.0,
            stable=stable,
            holding=False,
        )
        return out
