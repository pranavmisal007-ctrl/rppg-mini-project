import asyncio
import math
import os
import struct
import time

import cv2
import numpy as np
import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from contact_ppg import PPGTracker, analyze as analyze_contact_ppg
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


@app.websocket("/ws/contact-ppg")
async def contact_ppg_endpoint(websocket: WebSocket):
    """
    Fingertip PPG. The browser sends, about once a second, a rolling window of per-frame camera
    channel means: {"t": [s], "r": [...], "g": [...], "b": [...]} (see contact_ppg.analyze).
    Each message is answered with one JSON result; PPGTracker smooths the window estimates.
    """
    await websocket.accept()
    print("Contact PPG Client connected!")
    tracker = PPGTracker()

    try:
        while True:
            data = await websocket.receive_json()
            # The analysis is CPU-bound; run it off the event loop so other clients aren't stalled.
            result = await asyncio.to_thread(analyze_contact_ppg, data)
            await websocket.send_json(tracker.update(result))

    except WebSocketDisconnect:
        print("Contact PPG Client disconnected.")
    except Exception as e:
        print(f"Contact PPG WebSocket error: {e}")


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8765"))
    print(f"Starting server on http://0.0.0.0:{port}  (scan: /ws/scan, contact PPG: /ws/contact-ppg)")
    uvicorn.run("server:app", host="0.0.0.0", port=port, reload=False)
