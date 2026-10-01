"""
Offline benchmark: run the live rPPG engine over a recorded video and print the heart rate over time.

    python benchmark_rppg.py <video.mp4> [reference_bpm]

If a reference BPM (e.g. from a pulse oximeter recorded at the same time) is given, the mean
absolute error of the tracked estimate is reported.
"""
import sys

import cv2
import numpy as np

from rppg import RPPG_CONFIG, RPPGEngine, TemporalHRTracker
import phase1_tracker as p1


def skin_roi_mean_rgb(frame_bgr, lm, w, h):
    """Mean RGB over the forehead + cheek hulls (same ROI as the live server)."""
    hulls = [cv2.convexHull(p1.lm_px(lm, idx, w, h))
             for idx in (p1.FOREHEAD_IDX, p1.LEFT_CHEEK_IDX, p1.RIGHT_CHEEK_IDX)]
    mask = np.zeros(frame_bgr.shape[:2], np.uint8)
    cv2.fillPoly(mask, hulls, 255)
    gray = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY)
    mask[(gray < 40) | (gray > 245)] = 0
    if cv2.countNonZero(mask) < 200:
        return None
    b, g, r, _ = cv2.mean(frame_bgr, mask)
    return (r, g, b)


def run_benchmark(video_path, reference_bpm=None):
    import mediapipe as mp

    cap = cv2.VideoCapture(video_path)
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not fps or np.isnan(fps):
        fps = 30.0
    print(f"Benchmarking {video_path} at {fps:.1f} fps")

    engine = RPPGEngine()
    tracker = TemporalHRTracker(min_confidence=RPPG_CONFIG["min_confidence"])
    next_estimate, tracked = 0.0, []
    frame_idx = 0

    while cap.isOpened():
        ok, frame = cap.read()
        if not ok:
            break
        h, w = frame.shape[:2]
        t = frame_idx / fps                      # exact media time, immune to decode speed
        frame_idx += 1

        rgb = np.ascontiguousarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
        result = p1.landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))
        if not result.face_landmarks:
            continue
        roi = skin_roi_mean_rgb(frame, result.face_landmarks[0], w, h)
        if roi is None:
            continue
        engine.add_frame(t, roi, motion=0.0)

        if t >= next_estimate:
            next_estimate = t + RPPG_CONFIG["inference_interval_seconds"]
            res = engine.estimate(engine.snapshot())
            if res["method"] != "warming_up":
                tracker.add_estimate(res["bpm"], res["confidence"])
            bpm = tracker.get_stable_bpm()
            print(f"t={t:6.1f}s  window={res['bpm']:6.1f} BPM  conf={res['confidence']:.2f}  tracked={bpm:6.1f}  {res['method']}")
            if bpm > 0:
                tracked.append(bpm)

    cap.release()
    if not tracked:
        print("No confident heart-rate estimate was produced (face not found, too dark, or too short).")
        return
    print(f"\nFinal tracked HR: {tracked[-1]:.1f} BPM   (median {np.median(tracked):.1f})")
    if reference_bpm:
        print(f"MAE vs reference {reference_bpm}: {np.mean(np.abs(np.array(tracked) - reference_bpm)):.2f} BPM")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        run_benchmark(sys.argv[1], float(sys.argv[2]) if len(sys.argv) > 2 else None)
    else:
        print("Usage: python benchmark_rppg.py <video.mp4> [reference_bpm]")
