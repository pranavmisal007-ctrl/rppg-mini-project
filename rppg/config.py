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
    "window_seconds": 10.0,             # Aggregate 10 seconds of BVP for FFT
    
    "min_confidence": 0.40,             # Minimum SNR / Confidence to display BPM
    "fft_padding": 2048,                # Zero-padding for dense frequency grid
}
