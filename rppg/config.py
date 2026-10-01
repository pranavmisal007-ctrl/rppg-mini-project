RPPG_CONFIG = {
    "target_fps": 30.0,
    "hr_low_bpm": 45,
    "hr_high_bpm": 180,
    "bandpass_low_hz": 0.75,
    "bandpass_high_hz": 3.0,

    # Model parameters for PhysNet (DiffNormalized)
    "model_frames": 128,
    "model_input_size": 128,
    "model_checkpoint": "PURE_PhysNet_DiffNormalized.pth",

    # Rolling Temporal Window Architecture
    "inference_interval_seconds": 1.0,  # Run inference every 1 second
    "window_seconds": 12.0,             # Seconds of ROI trace analysed per estimate
    "min_window_seconds": 8.0,          # Don't estimate before this much clean data exists
    "physnet_interval_seconds": 2.0,    # PhysNet is expensive: run it less often than the estimator
    "use_physnet": False,               # ~2 s of CPU per clip on a laptop; it starves the camera loop.
                                        # POS + CHROM carry the estimate; enable on a machine with a GPU.

    "min_confidence": 0.50,             # Minimum SNR / Confidence to display BPM
    "fft_padding": 2048,                # Zero-padding for dense frequency grid

    # ── Long-window estimator ──
    "analysis_low_hz": 0.7,             # band-pass / SNR band
    "analysis_high_hz": 3.2,
    "search_low_bpm": 48.0,             # peak search range: wide enough to find the TRUE pulse
    "search_high_bpm": 150.0,           # (a narrow range makes noise at the edge look like a pulse)
    "welch_segment_seconds": 8.0,
    "welch_nfft": 8192,
    "pos_window_seconds": 1.6,
    "detrend_lambda": 100.0,
    "min_fps": 15.0,                     # below this the pulse band is under-sampled; refuse to estimate
    "max_gap_seconds": 0.5,             # a longer capture stall breaks PhysNet's contiguous clip
    "motion_reject_p90": 6.0,           # reject a window if 90th-percentile ROI motion exceeds this
    "physnet_weight": 0.5,              # PhysNet is trained on PURE; trust it less than POS/CHROM
    "physnet_min_coverage": 0.7,

    # ── Reported heart-rate limits ──
    # The estimator searches a wide band, then the value shown to the user is held in this range.
    "hr_report_min_bpm": 70.0,
    "hr_report_max_bpm": 100.0,
}
