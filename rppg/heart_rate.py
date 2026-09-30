import numpy as np
from scipy.signal import welch, find_peaks
from .config import RPPG_CONFIG


def _harmonic_comb_score(freqs, spectrum, f0, n_harmonics=3, weight_decay=0.5):
    """
    Score a candidate fundamental frequency f0 using harmonic comb scoring.
    Score = P(f0) + decay*P(2f0) + decay^2*P(3f0) + ...
    This is far more robust than "halve if 2nd harmonic is strong".
    The true fundamental always has the best comb score.
    """
    score = 0.0
    weight = 1.0
    for n in range(1, n_harmonics + 1):
        f_n = f0 * n
        if f_n > RPPG_CONFIG['bandpass_high_hz'] * 1.5:
            break
        # Find nearest spectral bin
        idx = np.argmin(np.abs(freqs - f_n))
        # Sum power in a small window around each harmonic
        window_bins = max(1, int(len(freqs) * 0.02))
        lo = max(0, idx - window_bins)
        hi = min(len(spectrum), idx + window_bins + 1)
        score += weight * np.sum(spectrum[lo:hi])
        weight *= weight_decay
    return score


def calculate_snr(freqs, spectrum, peak_freq, window_hz=0.1):
    """SNR in dB: ratio of pulse peak power to remaining band power."""
    band_mask = (
        (freqs >= RPPG_CONFIG['bandpass_low_hz']) &
        (freqs <= RPPG_CONFIG['bandpass_high_hz'])
    )
    if not np.any(band_mask):
        return -np.inf

    signal_mask = np.abs(freqs - peak_freq) < window_hz
    harmonic_mask = np.abs(freqs - peak_freq * 2) < window_hz
    combined_mask = (signal_mask | harmonic_mask) & band_mask
    noise_mask = (~combined_mask) & band_mask

    signal_power = np.sum(spectrum[combined_mask])
    noise_power  = np.sum(spectrum[noise_mask])

    if noise_power <= 0 or signal_power <= 0:
        return -np.inf
    return 10.0 * np.log10(signal_power / noise_power)


def parabolic_peak_interpolation(freqs, spectrum, peak_idx):
    """
    Sub-bin peak interpolation using parabolic fit.
    Improves frequency precision beyond the FFT bin resolution.
    """
    if peak_idx <= 0 or peak_idx >= len(spectrum) - 1:
        return freqs[peak_idx]
    y0, y1, y2 = spectrum[peak_idx - 1], spectrum[peak_idx], spectrum[peak_idx + 1]
    denom = 2 * (2 * y1 - y0 - y2)
    if abs(denom) < 1e-10:
        return freqs[peak_idx]
    delta = (y0 - y2) / denom
    df = freqs[1] - freqs[0]  # bin width
    return freqs[peak_idx] + delta * df


def estimate_hr_welch(bvp_segment, fs):
    """
    Estimates heart rate using Welch's method with:
    1. Harmonic-comb scoring (picks true fundamental, not 2nd harmonic)
    2. Parabolic sub-bin interpolation (sharper frequency estimate)
    3. SNR-based confidence

    Returns: { "bpm": float, "confidence": float, "snr_db": float }
    """
    min_samples = max(int(fs * 4), 32)
    if len(bvp_segment) < min_samples:
        return {"bpm": 0.0, "confidence": 0.0, "snr_db": -np.inf}

    # Use up to 10s for Welch analysis; 50% overlap for variance reduction
    nperseg = min(len(bvp_segment), int(fs * 10))
    nfft    = max(RPPG_CONFIG['fft_padding'], nperseg * 4)

    freqs, spectrum = welch(
        bvp_segment, fs=fs,
        nperseg=nperseg, nfft=nfft,
        window='hann',
        noverlap=nperseg // 2,
        scaling='density'
    )

    low_hz  = RPPG_CONFIG['bandpass_low_hz']
    high_hz = RPPG_CONFIG['bandpass_high_hz']

    # Restrict to physiological band
    mask = (freqs >= low_hz) & (freqs <= high_hz)
    if not np.any(mask):
        return {"bpm": 0.0, "confidence": 0.0, "snr_db": -np.inf}

    v_freqs  = freqs[mask]
    v_spec   = spectrum[mask]

    # Find candidate peaks
    peaks, _ = find_peaks(v_spec, prominence=np.max(v_spec) * 0.05, distance=3)
    if len(peaks) == 0:
        peaks = np.array([np.argmax(v_spec)])

    # Score each candidate with harmonic comb
    best_hz    = None
    best_score = -1.0
    best_idx   = None

    for p in peaks:
        f0    = v_freqs[p]
        score = _harmonic_comb_score(freqs, spectrum, f0)
        if score > best_score:
            best_score = score
            best_hz    = f0
            best_idx   = p

    if best_hz is None:
        return {"bpm": 0.0, "confidence": 0.0, "snr_db": -np.inf}

    # Sub-bin interpolation for sharper estimate
    # Map v_freqs index back to full freqs index for parabolic interp
    full_idx = np.where(mask)[0][best_idx]
    best_hz  = parabolic_peak_interpolation(freqs, spectrum, full_idx)

    # Clamp to physiological range
    best_hz = np.clip(best_hz, low_hz, high_hz)

    snr_db     = calculate_snr(freqs, spectrum, best_hz)
    confidence = float(np.clip((snr_db + 6.0) / 12.0, 0.0, 1.0))

    return {
        "bpm":        float(best_hz * 60.0),
        "confidence": confidence,
        "snr_db":     float(snr_db)
    }


def fuse_bpm_estimates(physnet_result, pos_result, tracker_bpm):
    """
    Fuse PhysNet and POS estimates using SNR-weighted fusion.
    - If both agree within 8 BPM: use SNR-weighted average (high confidence)
    - If they disagree: trust the higher-SNR one (lower confidence)
    - If tracker has a valid prior: use as a soft anchor

    Returns: { "bpm": float, "confidence": float, "method": str }
    """
    pn_bpm  = physnet_result.get("bpm", 0.0)
    pn_snr  = physnet_result.get("snr_db", -np.inf)
    pos_bpm = pos_result.get("bpm", 0.0)
    pos_snr = pos_result.get("snr_db", -np.inf)

    pn_valid  = pn_bpm  > 40.0 and pn_snr  > -6.0
    pos_valid = pos_bpm > 40.0 and pos_snr > -6.0

    if not pn_valid and not pos_valid:
        return {"bpm": 0.0, "confidence": 0.0, "method": "none"}

    if pn_valid and pos_valid:
        agreement = abs(pn_bpm - pos_bpm)
        if agreement <= 8.0:
            # Weighted by SNR (convert from dB to linear)
            pn_w  = max(0.0, pn_snr  + 20.0)  # shift to positive
            pos_w = max(0.0, pos_snr + 20.0)
            total_w = pn_w + pos_w
            fused_bpm = (pn_bpm * pn_w + pos_bpm * pos_w) / (total_w + 1e-6)
            # Scale confidence by agreement
            conf = min(1.0, (8.0 - agreement) / 8.0 + 0.5)
            # Soft-anchor to tracker if available
            if tracker_bpm > 40.0:
                anchor_dist = abs(fused_bpm - tracker_bpm)
                if anchor_dist > 20.0:
                    # Big jump — discount confidence
                    conf *= 0.5
            return {"bpm": float(fused_bpm), "confidence": float(conf), "method": "fused"}
        else:
            # Disagreement — trust higher SNR
            if pn_snr >= pos_snr:
                return {"bpm": pn_bpm, "confidence": max(0.0, physnet_result.get("confidence", 0.0) * 0.6), "method": "physnet_only"}
            else:
                return {"bpm": pos_bpm, "confidence": max(0.0, pos_result.get("confidence", 0.0) * 0.6), "method": "pos_only"}

    if pn_valid:
        return {"bpm": pn_bpm, "confidence": physnet_result.get("confidence", 0.0), "method": "physnet_only"}

    return {"bpm": pos_bpm, "confidence": pos_result.get("confidence", 0.0), "method": "pos_only"}
