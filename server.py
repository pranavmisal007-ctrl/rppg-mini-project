import cv2
import mediapipe as mp
import numpy as np
import time
import base64
import asyncio
import math
import heartpy as hp
from collections import deque
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
import uvicorn

# Import Phase 1 functionality
import phase1_tracker as p1

import sys
import os

sys.path.append(os.path.join(os.path.dirname(__file__), 'Rppg-Model-Updated'))

import torch
from neural_methods.model.PhysNet import PhysNet_padding_Encoder_Decoder_MAX

from rppg import (
    RPPG_CONFIG,
    diff_normalize_data,
    process_bvp_segment,
    resample_signal_to_uniform_grid,
    estimate_fps_from_timestamps,
    pos_algorithm,
    estimate_hr_welch,
    fuse_bpm_estimates,
    TemporalHRTracker
)

# Initialize PhysNet model globally
device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
print(f"Loading PhysNet on {device}...")
physnet_model = PhysNet_padding_Encoder_Decoder_MAX(frames=RPPG_CONFIG["model_frames"]).to(device)
model_path = os.path.join(os.path.dirname(__file__), 'Rppg-Model-Updated', 'final_model_release', RPPG_CONFIG["model_checkpoint"])
physnet_model.load_state_dict(torch.load(model_path, map_location=device))
physnet_model.eval()


# Motion thresholds
MOTION_GATE_MDIFF   = 8.0    # pixels — above this = significant motion frame (UI only)
MOTION_GATE_PEAK    = 12.0   # max peak in inference window to still accept the result


def run_physnet_inference(rgb_buffer_list, ts_buffer_list, motion_history_list, device, physnet_model, tracker_bpm=0.0):
    """
    Runs PhysNet + POS in parallel and fuses the results.
    Uses REAL fps computed from timestamps — never assumes 30fps.
    """
    # --- Motion gate (window-level) ---
    if motion_history_list:
        peak_motion = max(motion_history_list)
        if peak_motion > MOTION_GATE_PEAK:
            print(f"[Gate] Skipping — peak motion {peak_motion:.1f}px")
            return {"bpm": 0.0, "confidence": 0.0, "snr_db": -999.0, "bvp_list": [], "motion_rejected": True, "real_fps": 0.0, "method": "none"}

    try:
        timestamps = np.array(ts_buffer_list)

        # ── CRITICAL: Compute REAL fps from actual capture timestamps ──
        # If the webcam delivers 20fps but we assume 30fps, every BPM is ×1.5 wrong.
        real_fps = estimate_fps_from_timestamps(timestamps)
        print(f"[FPS] Real fps from timestamps: {real_fps:.2f}  (configured: {RPPG_CONFIG['target_fps']})")

        # ── Step 1: PhysNet BVP extraction ──
        frames_arr  = np.array(rgb_buffer_list, dtype=np.float32)
        diff_frames = diff_normalize_data(frames_arr)
        tensor_frames = torch.from_numpy(
            np.transpose(diff_frames, (3, 0, 1, 2))
        ).unsqueeze(0).to(device)

        with torch.no_grad():
            rPPG, _, _, _ = physnet_model(tensor_frames)

        raw_bvp = rPPG.squeeze().cpu().numpy()

        # Resample using REAL fps (returns signal + confirmed real_fps)
        uniform_bvp, real_fps_confirmed = resample_signal_to_uniform_grid(
            timestamps[1:], raw_bvp, real_fps
        )
        filtered_bvp = process_bvp_segment(uniform_bvp, real_fps_confirmed)
        pn_result    = estimate_hr_welch(filtered_bvp, real_fps_confirmed)

        # ── Step 2: POS classical baseline ──
        # Extract mean RGB per frame from the face crops
        rgb_arr      = np.array(rgb_buffer_list, dtype=np.float32)  # (T, H, W, 3)
        rgb_traces   = rgb_arr.mean(axis=(1, 2))                     # (T, 3)
        pos_raw      = pos_algorithm(rgb_traces)
        pos_uniform, _ = resample_signal_to_uniform_grid(timestamps[1:], pos_raw[1:], real_fps)
        pos_filtered = process_bvp_segment(pos_uniform, real_fps_confirmed)
        pos_result   = estimate_hr_welch(pos_filtered, real_fps_confirmed)

        print(f"[PhysNet] {pn_result['bpm']:.1f} BPM  SNR={pn_result['snr_db']:.1f}dB  conf={pn_result['confidence']:.2f}")
        print(f"[POS]     {pos_result['bpm']:.1f} BPM  SNR={pos_result['snr_db']:.1f}dB  conf={pos_result['confidence']:.2f}")

        # ── Step 3: Fusion ──
        fused = fuse_bpm_estimates(pn_result, pos_result, tracker_bpm)
        print(f"[Fused]   {fused['bpm']:.1f} BPM  conf={fused['confidence']:.2f}  method={fused['method']}")

        return {
            "bpm":            fused["bpm"],
            "confidence":     fused["confidence"],
            "snr_db":         max(pn_result["snr_db"], pos_result["snr_db"]),
            "bvp_list":       [round(float(x), 4) for x in filtered_bvp.tolist()[-60:]],
            "motion_rejected": False,
            "real_fps":       real_fps_confirmed,
            "method":         fused["method"]
        }

    except Exception as e:
        import traceback
        print(f"Inference error: {e}\n{traceback.format_exc()}")
        return {"bpm": 0.0, "confidence": 0.0, "snr_db": -999.0, "bvp_list": [], "motion_rejected": False, "real_fps": 0.0, "method": "error"}


hr_tracker = TemporalHRTracker(maxlen=10)

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

global_ts_ms = int(time.time() * 1000)


async def generate_frames(websocket: WebSocket):
    global global_ts_ms
    cap = cv2.VideoCapture(0)
    cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)

    if not cap.isOpened():
        print("ERROR: Cannot open camera.")
        return

    # Warmup
    await asyncio.sleep(1.0)
    for _ in range(10):
        cap.read()

    EAR_THRESH    = 0.22
    EAR_OPEN      = 0.27
    is_live       = False
    liveness_prog = 0
    eyes_closed   = False
    prev_nose     = None
    motion_score_p1 = 0

    phase         = 1
    prev_time     = time.time()
    fps           = 0.0

    prev_gray     = None
    hist_conf     = deque(maxlen=60)
    # Single full-face buffer — same approach PhysNet was trained on
    rgb_buffer    = deque(maxlen=RPPG_CONFIG["model_frames"])
    ts_buffer     = deque(maxlen=RPPG_CONFIG["model_frames"])
    motion_history = deque(maxlen=RPPG_CONFIG["model_frames"])
    phase3_ready  = False
    last_inference_time = 0.0
    inference_task = None
    last_bvp_list = []

    try:
        while True:
            ok, frame = cap.read()
            if not ok or frame is None:
                await asyncio.sleep(0.01)
                continue

            h, w = frame.shape[:2]
            now = time.time()
            fps = 0.9 * fps + 0.1 * (1.0 / max(now - prev_time, 1e-6))
            prev_time = now

            rgb    = np.ascontiguousarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
            now_ms = int(time.time() * 1000)
            if now_ms <= global_ts_ms:
                global_ts_ms += 1
            else:
                global_ts_ms = now_ms

            result = p1.landmarker.detect_for_video(mp_img, global_ts_ms)

            overlay = frame.copy()
            curr_gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)

            hulls = []
            fallback = False

            # Default JSON payload
            payload = {
                "phase": phase,
                "fps": round(fps, 1),
                "face_detected": False,
                "liveness_progress": liveness_prog,
                "is_live": is_live,
                "phase2": None
            }

            if result.face_landmarks:
                payload["face_detected"] = True
                lm = result.face_landmarks[0]

                # ── Draw Phase 1 Overlays ──
                p1.draw_mesh(frame, lm, w, h)
                xs = [int(p.x*w) for p in lm]
                ys = [int(p.y*h) for p in lm]
                x1, y1, x2, y2 = min(xs), min(ys), max(xs), max(ys)
                pad = 12
                cv2.rectangle(frame, (x1-pad, y1-pad), (x2+pad, y2+pad), p1.C_GREEN, 2, cv2.LINE_AA)

                fore   = p1.lm_px(lm, p1.FOREHEAD_IDX,    w, h)
                lcheek = p1.lm_px(lm, p1.LEFT_CHEEK_IDX,  w, h)
                rcheek = p1.lm_px(lm, p1.RIGHT_CHEEK_IDX, w, h)
                fh = cv2.convexHull(fore)
                lh = cv2.convexHull(lcheek)
                rh = cv2.convexHull(rcheek)
                hulls = [fh, lh, rh]

                cv2.fillPoly(overlay, [fh], p1.C_ORANGE)
                cv2.fillPoly(overlay, [lh], p1.C_BLUE)
                cv2.fillPoly(overlay, [rh], p1.C_BLUE)
                cv2.polylines(frame, [fh], True, (50,160,255), 2, cv2.LINE_AA)
                cv2.polylines(frame, [lh], True, (100,100,255), 2, cv2.LINE_AA)
                cv2.polylines(frame, [rh], True, (100,100,255), 2, cv2.LINE_AA)
                cv2.addWeighted(overlay, 0.32, frame, 0.68, 0, frame)

                # ── Liveness (Phase 1 & Continuous) ──
                planarity = p1.check_planarity(lm)
                is_flat = planarity < 0.005

                if is_flat:
                    liveness_prog = 0
                    is_live = False
                    phase = 1
                else:
                    leye = p1.lm_px(lm, p1.LEFT_EYE_IDX,  w, h)
                    reye = p1.lm_px(lm, p1.RIGHT_EYE_IDX, w, h)
                    avg_ear = (p1.ear(leye) + p1.ear(reye)) / 2.0

                    if avg_ear < EAR_THRESH:
                        eyes_closed = True
                    elif avg_ear > EAR_OPEN and eyes_closed:
                        liveness_prog = min(100, liveness_prog + 50)
                        eyes_closed = False

                    nose = lm[1]
                    curr_nose = (int(nose.x*w), int(nose.y*h))
                    if prev_nose:
                        d = math.hypot(curr_nose[0]-prev_nose[0], curr_nose[1]-prev_nose[1])
                        if 0.5 < d < 6.0:
                            motion_score_p1 += d
                            if motion_score_p1 > 40:
                                if liveness_prog < 50:
                                    liveness_prog = min(50, liveness_prog + 2)
                                else:
                                    motion_score_p1 = 0
                    prev_nose = curr_nose

                    if liveness_prog >= 100:
                        is_live = True
                        if phase == 1:
                            phase = 2

                payload["liveness_progress"] = liveness_prog
                payload["is_live"] = is_live
                payload["phase"] = phase

                # ── Phase 2 Metrics ──
                if phase == 2 or phase == 3:
                    ls, lum, lstd = p1.lighting_score(frame, hulls)
                    ms, mdiff     = p1.motion_score_fn(prev_gray, curr_gray, hulls)
                    qs, sharp     = p1.image_quality_score(frame, hulls)
                    cs            = p1.confidence_score(ls, ms, qs)
                    hist_conf.append(cs)
                    motion_history.append(mdiff)
                    fallback      = cs < p1.CONFIDENCE_THRESHOLD

                    payload["phase2"] = {
                        "lighting": {"score": float(round(ls, 1)), "mean_lum": float(round(lum, 1)), "std_lum": float(round(lstd, 1))},
                        "motion":   {"score": float(round(ms, 1)), "diff_px": float(round(mdiff, 1)), "label": "Still" if mdiff < 2 else ("Slight" if mdiff < 6 else "Moving")},
                        "quality":  {"score": float(round(qs, 1)), "sharpness": float(round(sharp, 1)), "label": "Sharp" if sharp > 300 else ("OK" if sharp > 80 else "Blurry")},
                        "confidence": float(round(cs, 1)),
                        "fallback_mode": bool(fallback),
                        "hist_conf": [float(round(x, 1)) for x in hist_conf]
                    }

                    # Phase 3: always buffer frames (don't clear on motion)
                    # Motion is only used to gate the Kalman update later
                    if not fallback:
                        phase3_ready = True
                    else:
                        phase3_ready = False
                        rgb_buffer.clear()
                        ts_buffer.clear()
                        motion_history.clear()

                    if phase3_ready:
                        phase = 3
                        payload["phase"] = phase

                        # Full face crop for PhysNet
                        x1c = max(0, x1 - pad)
                        y1c = max(0, y1 - pad)
                        x2c = min(w, x2 + pad)
                        y2c = min(h, y2 + pad)
                        face_crop = frame[y1c:y2c, x1c:x2c]
                        if face_crop.size > 0:
                            face_rgb = cv2.cvtColor(face_crop, cv2.COLOR_BGR2RGB)
                            face_128 = cv2.resize(face_rgb, (128, 128))
                            rgb_buffer.append(face_128)
                            ts_buffer.append(time.perf_counter())
                            motion_history.append(mdiff)   # track per-frame motion

                        # Inference dispatch
                        current_time = time.perf_counter()
                        if len(rgb_buffer) == RPPG_CONFIG["model_frames"]:
                            if (current_time - last_inference_time) >= RPPG_CONFIG["inference_interval_seconds"]:
                                if inference_task is None or inference_task.done():
                                    last_inference_time = current_time

                                    rgb_copy     = list(rgb_buffer)
                                    ts_copy      = list(ts_buffer)
                                    motion_copy  = list(motion_history)
                                    current_bpm  = hr_tracker.get_stable_bpm()

                                    inference_task = asyncio.create_task(
                                        asyncio.to_thread(
                                            run_physnet_inference,
                                            rgb_copy, ts_copy, motion_copy,
                                            device, physnet_model,
                                            current_bpm
                                        )
                                    )

                        # Check inference results
                        if inference_task and inference_task.done():
                            try:
                                res = inference_task.result()
                                was_rejected = res.get("motion_rejected", False)
                                real_fps     = res.get("real_fps", 0.0)
                                method       = res.get("method", "?")
                                print(f"[Result] BPM={res['bpm']:.1f}  SNR={res['snr_db']:.1f}dB  Conf={res['confidence']:.2f}  fps={real_fps:.1f}  method={method}  rejected={was_rejected}")
                                # Layer 3: only update Kalman if not motion-rejected
                                if not was_rejected and res["bpm"] > 0:
                                    hr_tracker.add_estimate(res["bpm"], res["confidence"])
                                last_bvp_list = res["bvp_list"]
                                payload["phase3_metrics"] = {
                                    "confidence": float(round(res["confidence"], 2)),
                                    "snr_db":     float(round(res["snr_db"], 2)),
                                    "real_fps":   float(round(real_fps, 1)),
                                    "method":     method
                                }
                            except Exception as e:
                                import traceback
                                print(f"PhysNet thread error: {e}", traceback.format_exc())
                            inference_task = None

                        stable_bpm = hr_tracker.get_stable_bpm()
                        payload["phase3"] = {
                            "hr": float(round(stable_bpm, 1)),
                            "bvp": last_bvp_list
                        }
                    else:
                        phase = 2
                        payload["phase"] = phase

            prev_gray = curr_gray.copy()

            encode_param = [int(cv2.IMWRITE_JPEG_QUALITY), 70]
            _, buffer = cv2.imencode('.jpg', frame, encode_param)
            frame_b64 = base64.b64encode(buffer).decode('utf-8')
            payload["frame_b64"] = frame_b64

            try:
                await websocket.send_json(payload)
            except Exception as json_err:
                import traceback
                print(f"JSON Error: {json_err}", traceback.format_exc())
                break
            await asyncio.sleep(0.033)  # ~30 fps cap

    except WebSocketDisconnect:
        print("Client disconnected.")
    except Exception as e:
        import traceback
        print(f"Error in generate_frames: {e}", traceback.format_exc())
    finally:
        cap.release()


@app.websocket("/")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    print("Client connected!")
    await generate_frames(websocket)

def _finite(value):
    # NaN/inf are not valid JSON; HeartPy returns NaN for metrics it can't compute.
    try:
        value = float(value)
    except (TypeError, ValueError):
        return 0.0
    return round(value, 2) if math.isfinite(value) else 0.0


def _spectral_purity(signal, sample_rate, heart_hz):
    centred = signal - np.mean(signal)
    power = np.abs(np.fft.rfft(centred * np.hanning(len(centred)))) ** 2
    freqs = np.fft.rfftfreq(len(centred), 1.0 / sample_rate)
    band = (freqs >= 0.7) & (freqs <= 3.5)
    near = (np.abs(freqs - heart_hz) < 0.15) | (np.abs(freqs - 2 * heart_hz) < 0.15)
    total = power[band].sum()
    return float(power[band & near].sum() / total) if total > 0 else 0.0


POOR_SIGNAL = {"status": "error", "message": "Poor signal quality. Cover the camera and flash fully and hold still."}


def analyze_contact_ppg(samples, sample_rate):
    """Turn a window of fingertip brightness samples into BPM / HRV / breathing rate."""
    try:
        sample_rate = float(sample_rate)
        signal = np.asarray(samples, dtype=float)
    except (TypeError, ValueError):
        return {"status": "error", "message": "Invalid data."}

    if signal.ndim != 1 or not np.all(np.isfinite(signal)) or not np.isfinite(sample_rate):
        return {"status": "error", "message": "Invalid data."}
    if len(signal) > 5000:
        signal = signal[-5000:]

    # The band-pass needs the sample rate well above 2 x 3.5 Hz.
    if sample_rate < 10:
        return {"status": "error", "message": "Camera frame rate too low to measure."}

    # Wait for at least 5 seconds of data
    if len(signal) < 50 or len(signal) / sample_rate < 5.0:
        return {"status": "waiting", "message": "Collecting data..."}

    # A flat signal means no finger / no pulsation; scaling it would divide by zero.
    if np.ptp(signal) < 1e-4:
        return POOR_SIGNAL

    try:
        filtered = hp.filter_signal(
            signal,
            cutoff=[0.7, 3.5],
            sample_rate=sample_rate,
            order=3,
            filtertype='bandpass'
        )
        # Camera brightness dips as blood volume rises, so flip it, then rescale:
        # HeartPy's peak detection expects a positive, offset signal, not a zero-centred one.
        filtered = hp.scale_data(-np.asarray(filtered))

        # high_precision interpolates peaks, which matters for HRV at phone frame rates.
        _, measures = hp.process(
            filtered, sample_rate=sample_rate, high_precision=True, high_precision_fs=250.0
        )

        bpm = _finite(measures['bpm'])
        if bpm <= 0:
            return POOR_SIGNAL

        # Reject noise that HeartPy happily "finds" beats in (e.g. no finger on the lens):
        # a real pulse concentrates its power at the heart rate and its first harmonic.
        if _spectral_purity(filtered, sample_rate, bpm / 60.0) < 0.4:
            return POOR_SIGNAL

        return {
            "status": "success",
            "bpm": bpm,
            "hrv_rmssd": _finite(measures.get('rmssd')),
            # HeartPy reports breathing in Hz under 'breathingrate'; convert to breaths/min.
            "breathing_rate": _finite(measures.get('breathingrate', 0) * 60),
        }
    except hp.exceptions.BadSignalWarning:
        return POOR_SIGNAL
    except Exception as e:
        import traceback
        print(f"Contact PPG processing error: {e}", traceback.format_exc())
        return POOR_SIGNAL


@app.websocket("/ws/contact-ppg")
async def contact_ppg_endpoint(websocket: WebSocket):
    await websocket.accept()
    print("Contact PPG Client connected!")

    try:
        while True:
            data = await websocket.receive_json()
            if not isinstance(data, dict):
                await websocket.send_json({"status": "error", "message": "Invalid data."})
                continue
            # HeartPy is CPU-bound; run it off the event loop so other clients aren't stalled.
            result = await asyncio.to_thread(
                analyze_contact_ppg, data.get("samples", []), data.get("sample_rate", 30.0)
            )
            await websocket.send_json(result)

    except WebSocketDisconnect:
        print("Contact PPG Client disconnected.")
    except Exception as e:
        print(f"Contact PPG WebSocket error: {e}")


if __name__ == "__main__":
    print("Starting WebSocket Server on ws://localhost:8765")
    uvicorn.run("server:app", host="0.0.0.0", port=8765, reload=False)
