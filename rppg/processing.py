import numpy as np
from scipy.signal import butter, sosfiltfilt, detrend, welch
from .config import RPPG_CONFIG


def diff_normalize_data(data):
    """
    Calculate discrete difference in video data along the time-axis and normalize.
    Matches rPPG-Toolbox DiffNormalized preprocessing.
    data shape: (T, H, W, C)
    """
    n, h, w, c = data.shape
    diffnormalized_len = n - 1
    diffnormalized_data = np.zeros((diffnormalized_len, h, w, c), dtype=np.float32)
    diffnormalized_data_padding = np.zeros((1, h, w, c), dtype=np.float32)
    for j in range(diffnormalized_len):
        diffnormalized_data[j] = (data[j + 1] - data[j]) / (data[j + 1] + data[j] + 1e-7)
    diffnormalized_data = diffnormalized_data / (np.std(diffnormalized_data) + 1e-7)
    diffnormalized_data = np.append(diffnormalized_data, diffnormalized_data_padding, axis=0)
    diffnormalized_data[np.isnan(diffnormalized_data)] = 0
    return diffnormalized_data


def estimate_fps_from_timestamps(timestamps):
    """
    CRITICAL: Compute the REAL frame rate from actual capture timestamps.
    Never assume a fixed fps. Webcams often deliver 20-25fps even when set to 30.
    If fps is wrong, every BPM reading is wrong by the same ratio.
    """
    if len(timestamps) < 2:
        return RPPG_CONFIG["target_fps"]
    diffs = np.diff(timestamps)
    # Remove outlier gaps (> 3× median, e.g. from brief stalls)
    median_dt = np.median(diffs)
    clean_diffs = diffs[diffs < 3.0 * median_dt]
    if len(clean_diffs) == 0:
        return RPPG_CONFIG["target_fps"]
    real_fps = 1.0 / np.mean(clean_diffs)
    # Clamp to sane range (5–60 fps)
    return float(np.clip(real_fps, 5.0, 60.0))


def bandpass_filter_sos(data, fs, lowcut=None, highcut=None, order=4):
    """
    Zero-phase Butterworth bandpass using second-order sections (sosfiltfilt).
    Zero-phase (sosfiltfilt) eliminates phase distortion, which is critical
    for accurate peak picking in BVP signals. Use order=4 for sharper rolloff.
    """
    lowcut  = lowcut  or RPPG_CONFIG['bandpass_low_hz']
    highcut = highcut or RPPG_CONFIG['bandpass_high_hz']
    nyq = 0.5 * fs
    low  = lowcut  / nyq
    high = highcut / nyq
    if low <= 0 or high >= 1.0 or low >= high:
        return data
    sos = butter(order, [low, high], btype='band', output='sos')
    return sosfiltfilt(sos, data)


def resample_signal_to_uniform_grid(timestamps, values, target_fps):
    """
    Resamples a non-uniformly sampled signal onto a uniform temporal grid.
    Uses the REAL elapsed duration from timestamps, not a frame-count assumption.
    """
    if len(timestamps) != len(values) or len(timestamps) < 2:
        return values, target_fps

    start_time = timestamps[0]
    end_time   = timestamps[-1]
    duration   = end_time - start_time
    if duration <= 0:
        return values, target_fps

    # Compute real fps from the timestamps
    real_fps = estimate_fps_from_timestamps(timestamps)

    num_target_samples = int(duration * real_fps)
    if num_target_samples < 4:
        return values, real_fps

    target_timestamps = np.linspace(start_time, end_time, num_target_samples)
    resampled_values  = np.interp(target_timestamps, timestamps, values)
    return resampled_values, real_fps


def pos_algorithm(rgb_traces):
    """
    POS (Plane Orthogonal to Skin) rPPG algorithm — Wang et al., 2017.
    Operates on (T, 3) RGB traces from face ROI.
    Returns a 1D BVP signal.

    This is a classical algorithm that needs NO training data and is often
    more accurate than a poorly-generalizing neural network.
    Run this in PARALLEL with PhysNet as a cross-check.
    """
    if rgb_traces.shape[0] < 10 or rgb_traces.shape[1] != 3:
        return np.zeros(rgb_traces.shape[0])

    # Normalize each channel by its temporal mean
    C = rgb_traces.T  # (3, T)
    mean_c = np.mean(C, axis=1, keepdims=True)
    mean_c = np.where(mean_c == 0, 1e-6, mean_c)
    Cn = C / mean_c  # normalized

    # POS projection matrix (from Wang 2017)
    # Projects RGB into the two skin-tone-orthogonal planes
    l = Cn.shape[1]
    H = np.zeros(l)
    for t in range(l - 1):
        # Temporal windowing
        m   = np.mean(Cn[:, max(0, t-1):t+1], axis=1)
        Cn_t = Cn[:, t] / (m + 1e-6)
        # POS projection
        S1 = Cn_t[0] - Cn_t[1]
        S2 = Cn_t[0] + Cn_t[1] - 2 * Cn_t[2]
        # Weight by standard deviation
        std1 = np.std(Cn[0, max(0, t-1):t+1]) + 1e-6
        std2 = np.std(Cn[1, max(0, t-1):t+1]) + 1e-6
        alpha = std1 / std2
        H[t] = S1 + alpha * S2

    return H


def process_bvp_segment(bvp, fs):
    """
    Applies detrending, zero-phase bandpass filtering, and Hann windowing.
    Uses sosfiltfilt (zero-phase) instead of lfilter for accurate peak positions.
    """
    if len(bvp) < 4:
        return bvp

    # 1. Detrend (removes slow drift / lighting changes)
    bvp = detrend(bvp)

    # 2. Zero-phase bandpass (no phase shift = accurate FFT peak locations)
    bvp = bandpass_filter_sos(bvp, fs,
                              RPPG_CONFIG['bandpass_low_hz'],
                              RPPG_CONFIG['bandpass_high_hz'])

    # 3. Hann window (reduces spectral leakage)
    window = np.hanning(len(bvp))
    bvp = bvp * window

    return bvp


# ═══════════════════════════════════════════════════════════════════════════
#  Windowed, long-trace pipeline primitives (used by rppg.engine)
# ═══════════════════════════════════════════════════════════════════════════
from numpy.lib.stride_tricks import sliding_window_view
from scipy import sparse
from scipy.sparse.linalg import spsolve


def detrend_smoothness(x, lam=100.0):
    """
    Smoothness-priors detrending (Tarvainen 2002), as used by rPPG-Toolbox.
    Removes slow baseline/illumination drift without distorting the pulse band.
    """
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    if n < 5:
        return x - np.mean(x)
    d2 = sparse.diags([1.0, -2.0, 1.0], [0, 1, 2], shape=(n - 2, n), format="csc")
    a = sparse.identity(n, format="csc") + (lam ** 2) * (d2.T @ d2)
    return x - spsolve(a.tocsc(), x)


def resample_uniform(timestamps, values, fs):
    """
    Resample irregularly timed samples onto a uniform grid at `fs` Hz.
    `values` is (n,) or (n, k). Returns (grid_times, resampled).
    """
    t = np.asarray(timestamps, dtype=np.float64)
    v = np.asarray(values, dtype=np.float64)
    if len(t) < 2:
        return t, v
    t, keep = np.unique(t, return_index=True)   # drop duplicate/out-of-order stamps
    v = v[keep]
    grid = np.arange(t[0], t[-1], 1.0 / fs)
    if v.ndim == 1:
        return grid, np.interp(grid, t, v)
    return grid, np.stack([np.interp(grid, t, v[:, c]) for c in range(v.shape[1])], axis=1)


def _windowed_projection(rgb, fs, win_sec, project):
    """Shared overlap-add scaffold for window-based chrominance methods (POS, CHROM).

    Fully vectorised: every sliding window is projected at once (the per-window Python loop used to
    cost ~20 ms per estimate and held the GIL while frames were being processed).
    `project` maps normalised windows (n_windows, 3, win) -> (n_windows, win).
    """
    n = len(rgb)
    win = int(round(win_sec * fs))
    out = np.zeros(n)
    if n < win or win < 8:
        return out
    c = sliding_window_view(rgb, win, axis=0)                        # (nw, 3, win)
    cn = c / (c.mean(axis=2, keepdims=True) + 1e-9)                  # temporal normalisation per window
    h = project(cn)
    h = h - h.mean(axis=1, keepdims=True)
    nw = h.shape[0]
    for k in range(win):                                             # overlap-add, 1-sample hop
        out[k:k + nw] += h[:, k]
    return out


def _std_ratio(a, b):
    return a.std(axis=1, keepdims=True) / (b.std(axis=1, keepdims=True) + 1e-9)


def pos_wang(rgb, fs, win_sec=1.6):
    """POS — Plane-Orthogonal-to-Skin (Wang et al., 2017). rgb: (n, 3) uniformly sampled."""
    def project(cn):
        s0 = cn[:, 1] - cn[:, 2]
        s1 = -2.0 * cn[:, 0] + cn[:, 1] + cn[:, 2]
        return s0 + _std_ratio(s0, s1) * s1

    return _windowed_projection(rgb, fs, win_sec, project)


def chrom_dehaan(rgb, fs, win_sec=1.6):
    """CHROM (De Haan & Jeanne, 2013). rgb: (n, 3) uniformly sampled."""
    def project(cn):
        xs = 3.0 * cn[:, 0] - 2.0 * cn[:, 1]
        ys = 1.5 * cn[:, 0] + cn[:, 1] - 1.5 * cn[:, 2]
        return xs - _std_ratio(xs, ys) * ys

    return _windowed_projection(rgb, fs, win_sec, project)
