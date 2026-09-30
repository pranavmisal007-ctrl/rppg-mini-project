import numpy as np
import time


class KalmanHRFilter:
    """
    2D Kalman filter for heart rate tracking.
    State: [bpm, bpm_velocity]

    Key improvements over simple EMA:
    - Measurement noise scales with 1/(SNR * quality): noisy readings barely move the estimate
    - Innovation gating: rejects measurements > 3σ from prediction (unless sustained)
    - Covariance inflation: when a window is rejected, uncertainty widens so the
      filter is ready to accept a genuinely new rate
    """
    def __init__(self, process_noise=0.3, measurement_noise=12.0, max_slew_bpm=5.0):
        self.x = np.array([0.0, 0.0])   # [bpm, d_bpm/dt]
        self.P = np.eye(2) * 100.0       # initial uncertainty
        self.Q = np.diag([process_noise, process_noise * 0.05])
        self.R_base = float(measurement_noise)
        self.max_slew = float(max_slew_bpm)
        self.initialized = False
        self.last_update  = None
        # Innovation gating
        self._gate_reject_count = 0     # consecutive gated-out measurements
        self.GATE_SIGMA = 3.0           # reject if innovation > 3σ
        self.GATE_PERSIST = 5           # after N rejects, reset (genuine HR change)

    def update(self, bpm_measurement, confidence=1.0):
        """
        Update with a new BPM measurement.
        confidence in [0,1] — higher confidence → lower measurement noise → larger Kalman gain.
        Returns smoothed BPM.
        """
        if bpm_measurement <= 0:
            # No measurement: inflate covariance so filter remains open
            self.P += self.Q * 5
            return self.x[0] if self.initialized else 0.0

        now = time.time()

        if not self.initialized:
            self.x[0]      = bpm_measurement
            self.initialized = True
            self.last_update = now
            return float(bpm_measurement)

        dt = max(now - self.last_update, 0.03)
        self.last_update = now

        # --- Predict ---
        F = np.array([[1.0, dt], [0.0, 1.0]])
        self.x = F @ self.x
        self.P = F @ self.P @ F.T + self.Q

        # --- Innovation ---
        innovation = bpm_measurement - self.x[0]

        # Slew-rate clamp before innovation gating
        max_innov = self.max_slew * dt
        innovation_clamped = np.clip(innovation, -max_innov, max_innov)

        # Effective measurement noise: inversely proportional to confidence
        R_eff = self.R_base / max(confidence, 0.05)

        # Innovation gating: σ² of innovation = H P Hᵀ + R
        H     = np.array([[1.0, 0.0]])
        S     = float(H @ self.P @ H.T) + R_eff
        sigma = np.sqrt(max(S, 1e-6))

        if abs(innovation) > self.GATE_SIGMA * sigma:
            self._gate_reject_count += 1
            if self._gate_reject_count < self.GATE_PERSIST:
                # Temporarily reject — inflate covariance so we stay ready
                self.P += self.Q * 3
                return float(np.clip(self.x[0], 40.0, 200.0))
            else:
                # Sustained deviation → genuine HR change: reset to new value
                self.x[0]      = bpm_measurement
                self.P         = np.eye(2) * 50.0
                self._gate_reject_count = 0
                return float(bpm_measurement)
        else:
            self._gate_reject_count = 0

        # --- Update ---
        K     = self.P @ H.T / S     # Kalman gain
        self.x = self.x + K.flatten() * innovation_clamped
        self.P = (np.eye(2) - K @ H) @ self.P

        # Hard physiological clamp
        self.x[0] = np.clip(self.x[0], 40.0, 200.0)
        return float(self.x[0])

    def get_bpm(self):
        return float(self.x[0]) if self.initialized else 0.0

    def reset(self):
        self.x    = np.array([0.0, 0.0])
        self.P    = np.eye(2) * 100.0
        self.initialized = False
        self.last_update  = None
        self._gate_reject_count = 0


class TemporalHRTracker:
    """Wrapper around KalmanHRFilter maintaining the external API used by server.py."""
    def __init__(self, maxlen=10, alpha=0.15, max_slew_rate=5.0):
        self.kalman = KalmanHRFilter(
            process_noise=0.3,
            measurement_noise=12.0,
            max_slew_bpm=max_slew_rate
        )

    def add_estimate(self, bpm, confidence):
        if bpm <= 0:
            return
        self.kalman.update(bpm, confidence)

    def get_stable_bpm(self):
        return self.kalman.get_bpm()

    def reset(self):
        self.kalman.reset()
