import asyncio
import math
import os
import struct
import time

import cv2
import heartpy as hp
import numpy as np
import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from face_session import FaceScanSession

MAX_SCAN_SESSIONS = int(os.environ.get("MAX_SCAN_SESSIONS", "2"))   # face tracking is CPU-heavy
MAX_FRAME_BYTES = 2_000_000

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_active_scans = 0


@app.get("/")
async def health():
    """Render's health check (and a quick way to confirm the service is up)."""
    return {"status": "ok"}


@app.websocket("/ws/scan")
async def scan_endpoint(websocket: WebSocket):
    """
    Face rPPG. The browser streams its own camera: each binary message is
    [float64 little-endian capture time in seconds][JPEG bytes]. The server answers every frame with
    a JSON payload; the browser sends the next frame only after that answer, so a slow server simply
    lowers the frame rate instead of building a backlog.
    """
    global _active_scans
    await websocket.accept()
    if _active_scans >= MAX_SCAN_SESSIONS:
        await websocket.send_json({"error": "busy", "message": "The scanner is busy. Try again in a minute."})
        await websocket.close()
        return

    _active_scans += 1
    session = None
    loop = asyncio.get_running_loop()
    stats = {"t0": time.perf_counter(), "n": 0, "proc": 0.0}   # throughput diagnostics
    try:
        session = FaceScanSession()
        print(f"Scan client connected ({_active_scans} active).")
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break
            data = message.get("bytes")
            if not data or len(data) < 16 or len(data) > MAX_FRAME_BYTES:
                await websocket.send_json({"phase": 0, "skipped": True})
                continue

            t_capture = struct.unpack_from("<d", data, 0)[0]
            frame = cv2.imdecode(np.frombuffer(data, np.uint8, offset=8), cv2.IMREAD_COLOR)
            if frame is None or not math.isfinite(t_capture):
                await websocket.send_json({"phase": 0, "skipped": True})
                continue

            t_proc = time.perf_counter()
            payload = await loop.run_in_executor(session.pool, session.process, frame, t_capture)
            stats["n"] += 1
            stats["proc"] += time.perf_counter() - t_proc
            if time.perf_counter() - stats["t0"] >= 5.0:
                span = time.perf_counter() - stats["t0"]
                print(f"[PERF] received {stats['n'] / span:.1f} fps, process() {1000 * stats['proc'] / stats['n']:.0f} ms/frame, "
                      f"server busy {100 * stats['proc'] / span:.0f}%")
                stats.update(t0=time.perf_counter(), n=0, proc=0.0)
            await websocket.send_json(payload if payload is not None else {"phase": 0, "skipped": True})
    except WebSocketDisconnect:
        pass
    except Exception as e:
        import traceback
        print(f"Scan session error: {e}", traceback.format_exc())
    finally:
        _active_scans -= 1
        if session is not None:
            session.close()
        print(f"Scan client disconnected ({_active_scans} active).")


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
    port = int(os.environ.get("PORT", "8765"))
    print(f"Starting server on http://0.0.0.0:{port}  (scan: /ws/scan, contact PPG: /ws/contact-ppg)")
    uvicorn.run("server:app", host="0.0.0.0", port=port, reload=False)
