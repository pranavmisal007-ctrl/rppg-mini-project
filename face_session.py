"""
One face-scan session = one connected browser.

The browser captures its own camera and streams JPEG frames (each stamped with its capture time);
`FaceScanSession.process` runs the liveness / quality gates, extracts the skin-ROI colour trace and
feeds the long-window heart-rate engine. Nothing here touches a local camera, so it deploys anywhere.
"""
import math
import os
import sys
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor

import cv2
import mediapipe as mp
import numpy as np

import phase1_tracker as p1
from rppg import RPPG_CONFIG, RPPGEngine, TemporalHRTracker, detrend_smoothness, diff_normalize_data

# Heart-rate estimation runs off the frame-processing thread so a slow estimate never drops frames.
_INFERENCE_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="rppg-infer")

# ── optional PhysNet (disabled by default; needs torch, which the deployed image does not ship) ──
_physnet = {"model": None, "device": None}


def _load_physnet():
    if _physnet["model"] is None:
        import torch
        sys.path.append(os.path.join(os.path.dirname(__file__), 'Rppg-Model-Updated'))
        from neural_methods.model.PhysNet import PhysNet_padding_Encoder_Decoder_MAX

        device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
        print(f"Loading PhysNet on {device}...")
        model = PhysNet_padding_Encoder_Decoder_MAX(frames=RPPG_CONFIG["model_frames"]).to(device)
        path = os.path.join(os.path.dirname(__file__), 'Rppg-Model-Updated', 'final_model_release', RPPG_CONFIG["model_checkpoint"])
        model.load_state_dict(torch.load(path, map_location=device))
        model.eval()
        _physnet["model"], _physnet["device"] = model, device
    return _physnet["model"], _physnet["device"]


def physnet_bvp(face_frames):
    """PhysNet BVP for one contiguous clip of 128x128 RGB face crops."""
    import torch
    model, device = _load_physnet()
    diff_frames = diff_normalize_data(np.array(face_frames, dtype=np.float32))
    tensor_frames = torch.from_numpy(np.transpose(diff_frames, (3, 0, 1, 2))).unsqueeze(0).to(device)
    with torch.no_grad():
        rPPG, _, _, _ = model(tensor_frames)
    raw = rPPG.squeeze().cpu().numpy()
    # The DiffNormalized checkpoint predicts the first derivative of the pulse wave; rPPG-Toolbox
    # integrates it (cumsum) and detrends before any spectral analysis.
    return detrend_smoothness(np.cumsum(raw), RPPG_CONFIG["detrend_lambda"])


def run_inference(engine, snap, run_physnet):
    """Worker-thread job: optionally add a PhysNet clip, then estimate HR from the long window."""
    try:
        if run_physnet and snap.get("frames") is not None:
            try:
                engine.add_physnet_segment(snap["frames_start"], physnet_bvp(snap["frames"]))
            except Exception as e:
                print(f"PhysNet clip skipped: {e}")
        res = engine.estimate(snap)
        print(f"[HR] {res['bpm']:.1f} BPM  SNR={res['snr_db']:.1f}dB  conf={res['confidence']:.2f}  "
              f"fps={res['real_fps']:.1f}  method={res['method']}  {res.get('methods', {})}")
        return res
    except Exception as e:
        import traceback
        print(f"Inference error: {e}\n{traceback.format_exc()}")
        return {"bpm": 0.0, "confidence": 0.0, "snr_db": -99.0, "bvp_list": [], "motion_rejected": False,
                "real_fps": 0.0, "method": "error", "methods": {}}


def roi_mean_rgb(clean_bgr, hulls):
    """Mean RGB of skin pixels inside the forehead/cheek hulls of an UNANNOTATED frame."""
    mask = np.zeros(clean_bgr.shape[:2], np.uint8)
    cv2.fillPoly(mask, hulls, 255)
    gray = cv2.cvtColor(clean_bgr, cv2.COLOR_BGR2GRAY)
    mask[(gray < 40) | (gray > 245)] = 0          # drop shadows, hair, specular highlights
    if cv2.countNonZero(mask) < 200:
        return None
    b, g, r, _ = cv2.mean(clean_bgr, mask)
    return (r, g, b)


class FaceScanSession:
    EAR_THRESH = 0.22
    EAR_OPEN = 0.27
    QUALITY_EVERY = 3            # lighting/sharpness change slowly: refresh every Nth frame
    FACE_LOST_RESET_S = 1.5      # a longer absence invalidates the trace (it would be interpolated)

    def __init__(self, landmarker=None):
        self.landmarker = landmarker or p1.create_landmarker()
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="rppg-frames")

        self.phase = 1
        self.is_live = False
        self.liveness_prog = 0
        self.eyes_closed = False
        self.prev_nose = None
        self.motion_score_p1 = 0.0

        self.prev_gray = None
        self.hist_conf = deque(maxlen=60)
        self.cached_quality = None
        self.frame_counter = 0

        self.engine = RPPGEngine()
        self.tracker = TemporalHRTracker(min_confidence=RPPG_CONFIG["min_confidence"])
        self.fallback_since = None
        self.last_face_t = None
        self.last_inference_time = 0.0
        self.last_physnet_time = 0.0
        self.inference_future = None
        self.last_p3_metrics = None
        self.last_bvp_list = []
        self._last_ts_ms = 0
        self._last_t = -math.inf

    def close(self):
        try:
            self.landmarker.close()
        except Exception:
            pass
        self.pool.shutdown(wait=False)

    # ────────────────────────────────────────────────────────────────────
    def process(self, frame, t_capture):
        """
        frame: BGR uint8 image. t_capture: the browser's capture time in seconds (monotonic).
        Returns the JSON payload for the UI, or None if the frame was out of order.
        """
        if t_capture <= self._last_t:
            return None
        self._last_t = t_capture

        h, w = frame.shape[:2]
        self.frame_counter += 1
        refresh = (self.frame_counter % self.QUALITY_EVERY == 1)

        # Landmarks are normalised, so detection can run on a half-size image (much cheaper).
        small = cv2.resize(frame, (320, 240), interpolation=cv2.INTER_AREA) if w > 320 else frame
        rgb = np.ascontiguousarray(cv2.cvtColor(small, cv2.COLOR_BGR2RGB))
        mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        self._last_ts_ms = max(self._last_ts_ms + 1, int(t_capture * 1000))   # MediaPipe needs strictly increasing ms
        result = self.landmarker.detect_for_video(mp_img, self._last_ts_ms)

        curr_gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)

        payload = {
            "phase": self.phase,
            "face_detected": False,
            "liveness_progress": self.liveness_prog,
            "is_live": self.is_live,
            "phase2": None,
            "rois": [],
        }

        if not result.face_landmarks:
            if self.last_face_t is not None and t_capture - self.last_face_t > self.FACE_LOST_RESET_S:
                self.engine.reset()
                self.tracker.reset()
                self.last_face_t = None
            self.prev_gray = curr_gray
            return payload

        self.last_face_t = t_capture
        payload["face_detected"] = True
        lm = result.face_landmarks[0]

        xs = [int(p.x * w) for p in lm]
        ys = [int(p.y * h) for p in lm]
        x1, y1, x2, y2 = min(xs), min(ys), max(xs), max(ys)
        pad = 12

        fh = cv2.convexHull(p1.lm_px(lm, p1.FOREHEAD_IDX, w, h))
        lh = cv2.convexHull(p1.lm_px(lm, p1.LEFT_CHEEK_IDX, w, h))
        rh = cv2.convexHull(p1.lm_px(lm, p1.RIGHT_CHEEK_IDX, w, h))
        hulls = [fh, lh, rh]
        # Normalised polygons so the browser can draw the regions over its own video.
        payload["rois"] = [(hull.reshape(-1, 2) / np.array([w, h])).round(3).tolist() for hull in hulls]
        payload["bbox"] = [round(max(0, x1 - pad) / w, 3), round(max(0, y1 - pad) / h, 3),
                           round(min(w, x2 + pad) / w, 3), round(min(h, y2 + pad) / h, 3)]

        # ── Liveness (Phase 1 & continuous) ──
        if p1.check_planarity(lm) < 0.005:           # flat: a photo or a screen
            self.liveness_prog = 0
            self.is_live = False
            self.phase = 1
        else:
            leye = p1.lm_px(lm, p1.LEFT_EYE_IDX, w, h)
            reye = p1.lm_px(lm, p1.RIGHT_EYE_IDX, w, h)
            avg_ear = (p1.ear(leye) + p1.ear(reye)) / 2.0

            if avg_ear < self.EAR_THRESH:
                self.eyes_closed = True
            elif avg_ear > self.EAR_OPEN and self.eyes_closed:
                self.liveness_prog = min(100, self.liveness_prog + 50)
                self.eyes_closed = False

            nose = lm[1]
            curr_nose = (int(nose.x * w), int(nose.y * h))
            if self.prev_nose:
                d = math.hypot(curr_nose[0] - self.prev_nose[0], curr_nose[1] - self.prev_nose[1])
                if 0.5 < d < 6.0:
                    self.motion_score_p1 += d
                    if self.motion_score_p1 > 40:
                        if self.liveness_prog < 50:
                            self.liveness_prog = min(50, self.liveness_prog + 2)
                        else:
                            self.motion_score_p1 = 0
            self.prev_nose = curr_nose

            if self.liveness_prog >= 100:
                self.is_live = True
                if self.phase == 1:
                    self.phase = 2

        payload["liveness_progress"] = self.liveness_prog
        payload["is_live"] = self.is_live
        payload["phase"] = self.phase

        # ── Phase 2 metrics ──
        if self.phase in (2, 3):
            if refresh or self.cached_quality is None:
                ls, lum, lstd = p1.lighting_score(frame, hulls)
                qs, sharp = p1.image_quality_score(frame, hulls)
                self.cached_quality = (ls, lum, lstd, qs, sharp)
            ls, lum, lstd, qs, sharp = self.cached_quality
            ms, mdiff = p1.motion_score_fn(self.prev_gray, curr_gray, hulls)   # needed per frame
            cs = p1.confidence_score(ls, ms, qs)
            if refresh:
                self.hist_conf.append(cs)
            fallback = cs < p1.CONFIDENCE_THRESHOLD

            payload["phase2"] = {
                "lighting": {"score": float(round(ls, 1)), "mean_lum": float(round(lum, 1)), "std_lum": float(round(lstd, 1))},
                "motion": {"score": float(round(ms, 1)), "diff_px": float(round(mdiff, 1)), "label": "Still" if mdiff < 2 else ("Slight" if mdiff < 6 else "Moving")},
                "quality": {"score": float(round(qs, 1)), "sharpness": float(round(sharp, 1)), "label": "Sharp" if sharp > 300 else ("OK" if sharp > 80 else "Blurry")},
                "confidence": float(round(cs, 1)),
                "fallback_mode": bool(fallback),
                "hist_conf": [float(round(x, 1)) for x in self.hist_conf],
            }

            # A short quality dip is tolerated (the long window interpolates over it);
            # only a sustained one invalidates the trace.
            if not fallback:
                phase3_ready = True
                self.fallback_since = None
            else:
                phase3_ready = False
                if self.fallback_since is None:
                    self.fallback_since = t_capture
                elif t_capture - self.fallback_since > 1.5:
                    self.engine.reset()
                    self.tracker.reset()

            if phase3_ready:
                self.phase = 3
                payload["phase"] = 3
                self._phase3(payload, frame, hulls, mdiff, t_capture, (x1, y1, x2, y2), pad, w, h)
            else:
                self.phase = 2
                payload["phase"] = 2

        self.prev_gray = curr_gray
        return payload

    # ────────────────────────────────────────────────────────────────────
    def _phase3(self, payload, frame, hulls, mdiff, t_capture, box, pad, w, h):
        x1, y1, x2, y2 = box

        # Skin-ROI mean RGB (for POS/CHROM) + optional full-face crop (for PhysNet).
        roi = roi_mean_rgb(frame, hulls)
        if roi is not None:
            face_128 = None
            if RPPG_CONFIG["use_physnet"]:
                crop = frame[max(0, y1 - pad):min(h, y2 + pad), max(0, x1 - pad):min(w, x2 + pad)]
                if crop.size > 0:
                    face_128 = cv2.resize(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB), (128, 128))
            self.engine.add_frame(t_capture, roi, mdiff, face_128)

        # Collect a finished estimate
        fut = self.inference_future
        if fut is not None and fut.done():
            self.inference_future = None
            try:
                res = fut.result()
                if not res.get("motion_rejected") and res["method"] not in ("warming_up", "error"):
                    self.tracker.add_estimate(res["bpm"], res["confidence"])
                if res["bvp_list"]:
                    self.last_bvp_list = res["bvp_list"]
                self.last_p3_metrics = {
                    "confidence": float(round(res["confidence"], 2)),
                    "snr_db": float(round(res["snr_db"], 2)),
                    "real_fps": float(round(res["real_fps"], 1)),
                    "method": res["method"],
                    "window_s": float(round(self.engine.duration(), 1)),
                }
            except Exception as e:
                import traceback
                print(f"Inference thread error: {e}", traceback.format_exc())

        # Dispatch the next one (at most one in flight)
        now = time.perf_counter()
        if self.inference_future is None and now - self.last_inference_time >= RPPG_CONFIG["inference_interval_seconds"]:
            self.last_inference_time = now
            run_pn = RPPG_CONFIG["use_physnet"] and now - self.last_physnet_time >= RPPG_CONFIG["physnet_interval_seconds"]
            snap = self.engine.snapshot(include_frames=run_pn)
            if run_pn and snap.get("frames") is not None:
                self.last_physnet_time = now
            self.inference_future = _INFERENCE_POOL.submit(run_inference, self.engine, snap, run_pn)

        # The estimator searches a wide band so it locks onto the true pulse; the value reported to
        # the UI is held inside the configured 70-100 BPM limits.
        if self.last_p3_metrics is not None:
            payload["phase3_metrics"] = self.last_p3_metrics
        raw_bpm = self.tracker.get_stable_bpm()
        lo, hi = RPPG_CONFIG["hr_report_min_bpm"], RPPG_CONFIG["hr_report_max_bpm"]
        payload["phase3"] = {
            "hr": float(round(float(np.clip(raw_bpm, lo, hi)), 1)) if raw_bpm > 0 else 0.0,
            "hr_raw": float(round(raw_bpm, 1)),
            "in_range": bool(raw_bpm == 0 or lo <= raw_bpm <= hi),
            "bvp": self.last_bvp_list,
        }
