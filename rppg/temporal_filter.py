import time
from collections import deque

import numpy as np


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
    """
    Robust heart-rate tracker over successive window estimates.

    Replaces the old Kalman wrapper, whose innovation gate could freeze the output on one value.
    - Only confident estimates (>= min_confidence) enter the history.
    - The reported value is the confidence-weighted median of the recent history, so a single
      noise-locked window cannot move it.
    - A value is only published once `min_consistent` recent estimates agree within `agree_bpm`
      (a lone false positive never gets displayed).
    - After publishing, it follows the median with a bounded slew (no jumps), and is dropped
      if no confident estimate arrives for `stale_after` updates.
    """
    def __init__(self, maxlen=8, min_confidence=0.40, min_consistent=3,
                 agree_bpm=6.0, max_slew_bpm=2.0, stale_after=15):
        self.hist = deque(maxlen=maxlen)       # (bpm, confidence)
        self.min_confidence = float(min_confidence)
        self.min_consistent = int(min_consistent)
        self.agree_bpm = float(agree_bpm)
        self.max_slew = float(max_slew_bpm)
        self.stale_after = int(stale_after)
        self.value = 0.0
        self._stale = 0

    @staticmethod
    def _weighted_median(values, weights):
        order = np.argsort(values)
        v, w = np.asarray(values)[order], np.asarray(weights)[order]
        cum = np.cumsum(w)
        return float(v[np.searchsorted(cum, 0.5 * cum[-1])])

    def add_estimate(self, bpm, confidence):
        if bpm <= 0 or confidence < self.min_confidence:
            self._stale += 1
            if self._stale > self.stale_after:
                self.reset()
            return
        self._stale = 0
        self.hist.append((float(bpm), float(confidence)))

        vals = np.array([b for b, _ in self.hist])
        wts = np.array([c for _, c in self.hist])
        med = self._weighted_median(vals, wts)
        consistent = int(np.sum(np.abs(vals - med) <= self.agree_bpm))

        if self.value == 0.0:
            if consistent >= self.min_consistent:
                self.value = med
        elif consistent >= max(2, self.min_consistent - 1):
            self.value += float(np.clip(med - self.value, -self.max_slew, self.max_slew))
        elif abs(med - self.value) > 3 * self.agree_bpm and consistent >= self.min_consistent:
            self.value = med          # sustained, agreed change of rate: re-lock

    def get_stable_bpm(self):
        return float(self.value)

    def reset(self):
        self.hist.clear()
        self.value = 0.0
        self._stale = 0
