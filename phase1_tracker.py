import cv2
import mediapipe as mp
import numpy as np
import os
import time
from math import hypot
from collections import deque

# ═══════════════════════════════════════════════════════════════════════════
#  MediaPipe Setup
# ═══════════════════════════════════════════════════════════════════════════
BaseOptions       = mp.tasks.BaseOptions
FaceLandmarker    = mp.tasks.vision.FaceLandmarker
FaceLandmarkerOpt = mp.tasks.vision.FaceLandmarkerOptions
RunningMode       = mp.tasks.vision.RunningMode

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH = os.path.join(SCRIPT_DIR, 'face_landmarker.task')

options = FaceLandmarkerOpt(
    base_options=BaseOptions(model_asset_path=MODEL_PATH),
    running_mode=RunningMode.VIDEO,
    num_faces=1,
    min_face_detection_confidence=0.4,
    min_face_presence_confidence=0.4,
    min_tracking_confidence=0.4,
)


def create_landmarker():
    """A fresh VIDEO-mode landmarker. Each web session needs its own: it keeps tracking state."""
    return FaceLandmarker.create_from_options(options)


landmarker = create_landmarker()

# ═══════════════════════════════════════════════════════════════════════════
#  Landmark Index Groups
# ═══════════════════════════════════════════════════════════════════════════
FOREHEAD_IDX   = [10,109,67,103,54,21,162,127,152,356,389,251,284,332,297,338,10]
LEFT_CHEEK_IDX = [116,117,118,100,126,209,49,131,134,116]
RIGHT_CHEEK_IDX= [345,346,347,329,355,429,279,360,363,345]
LEFT_EYE_IDX   = [33,160,158,133,153,144]
RIGHT_EYE_IDX  = [362,385,387,263,373,380]

FACE_CONNECTIONS = [
    (10,338),(338,297),(297,332),(332,284),(284,251),(251,389),(389,356),(356,454),
    (454,323),(323,361),(361,288),(288,397),(397,365),(365,379),(379,378),(378,400),
    (400,377),(377,152),(152,148),(148,176),(176,149),(149,150),(150,136),(136,172),
    (172,58),(58,132),(132,93),(93,234),(234,127),(127,162),(162,21),(21,54),
    (54,103),(103,67),(67,109),(109,10),
    (168,6),(6,197),(197,195),(195,5),
    (33,7),(7,163),(163,144),(144,145),(145,153),(153,154),(154,155),(155,133),
    (133,173),(173,157),(157,158),(158,159),(159,160),(160,161),(161,246),(246,33),
    (362,382),(382,381),(381,380),(380,374),(374,373),(373,390),(390,249),(249,263),
    (263,466),(466,388),(388,387),(387,386),(386,385),(385,384),(384,398),(398,362),
    (78,95),(95,88),(88,178),(178,87),(87,14),(14,317),(317,402),(402,318),(318,324),(324,308),
    (78,191),(191,80),(80,81),(81,82),(82,13),(13,312),(312,311),(311,310),(310,415),(415,308),
]

# ═══════════════════════════════════════════════════════════════════════════
#  Colour Constants
# ═══════════════════════════════════════════════════════════════════════════
C_GREEN  = (0, 220, 60)
C_TEAL   = (0, 255, 180)
C_ORANGE = (30, 140, 255)
C_BLUE   = (255, 80, 60)
C_WHITE  = (230, 230, 230)
C_GREY   = (120, 120, 120)
C_RED    = (40, 40, 220)
C_YELLOW = (30, 210, 255)

CONFIDENCE_THRESHOLD = 45.0   # below this → flashlight fallback warning

# ═══════════════════════════════════════════════════════════════════════════
#  Helper: geometry
# ═══════════════════════════════════════════════════════════════════════════
def lm_px(lm_list, indices, w, h):
    return np.array([[int(lm_list[i].x*w), int(lm_list[i].y*h)]
                     for i in indices], dtype=np.int32)

def ear(pts):
    if len(pts) != 6:
        return 0.3
    p1,p2,p3,p4,p5,p6 = pts
    return (hypot(*(p2-p6)) + hypot(*(p3-p5))) / (2.0*max(hypot(*(p1-p4)),1e-6))

def draw_mesh(img, lm, w, h):
    for a,b in FACE_CONNECTIONS:
        if a < len(lm) and b < len(lm):
            cv2.line(img,
                     (int(lm[a].x*w), int(lm[a].y*h)),
                     (int(lm[b].x*w), int(lm[b].y*h)),
                     C_TEAL, 1, cv2.LINE_AA)

def check_planarity(lm):
    """
    Fits a plane to the 3D landmarks (x, y, z) and returns the ratio of 
    variance in the normal direction to the primary direction.
    A very small ratio indicates a flat surface (photo on phone).
    """
    pts = np.array([[p.x, p.y, p.z] for p in lm])
    pts = pts - np.mean(pts, axis=0)
    try:
        _, S, _ = np.linalg.svd(pts)
        if S[0] == 0:
            return 0.0
        return float(S[2] / S[0])
    except np.linalg.LinAlgError:
        return 0.0


# ═══════════════════════════════════════════════════════════════════════════
#  Helper: ROI pixel extraction
# ═══════════════════════════════════════════════════════════════════════════
def roi_mask(shape, hull):
    mask = np.zeros(shape[:2], dtype=np.uint8)
    cv2.fillPoly(mask, [hull], 255)
    return mask

def extract_roi_pixels(frame_gray, hull):
    mask = roi_mask(frame_gray.shape, hull)
    return frame_gray[mask > 0]

def extract_roi_pixels_color(frame_bgr, hull):
    mask = roi_mask(frame_bgr.shape, hull)
    return frame_bgr[mask > 0]

# ═══════════════════════════════════════════════════════════════════════════
#  Phase 2 Metrics (all numpy-based)
# ═══════════════════════════════════════════════════════════════════════════
def lighting_score(frame_bgr, hulls):
    """
    Returns (score 0-100, mean_lum, uniformity).
    Uses the Y channel of YCrCb; ideal lum = 100-200.
    """
    ycrcb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2YCrCb)
    y_ch  = ycrcb[:,:,0].astype(np.float32)
    pixels = []
    for h in hulls:
        mask = roi_mask(frame_bgr.shape, h)
        px = y_ch[mask > 0]
        if px.size > 0:
            pixels.append(px)
    if not pixels:
        return 0.0, 0.0, 0.0
    all_px    = np.concatenate(pixels)
    mean_lum  = float(np.mean(all_px))
    std_lum   = float(np.std(all_px))
    # Brightness score: penalise under-exposure (<80) and over-exposure (>210)
    if mean_lum < 40 or mean_lum > 240:
        bright_score = 0.0
    elif 90 <= mean_lum <= 190:
        bright_score = 100.0
    else:
        dist = min(abs(mean_lum - 90), abs(mean_lum - 190))
        bright_score = max(0, 100 - dist * 2)
    # Uniformity: low std = uniform light
    uniform_score = max(0.0, 100.0 - std_lum * 1.5)
    score = 0.6*bright_score + 0.4*uniform_score
    return float(np.clip(score, 0, 100)), mean_lum, float(std_lum)

def motion_score_fn(prev_gray, curr_gray, hulls):
    """
    Returns (score 0-100, motion_px).
    Frame difference inside ROI; lower diff → higher score.
    """
    if prev_gray is None:
        return 100.0, 0.0
    diff   = cv2.absdiff(curr_gray, prev_gray).astype(np.float32)
    pixels = []
    for h in hulls:
        mask = roi_mask(curr_gray.shape, h)
        px = diff[mask > 0]
        if px.size > 0:
            pixels.append(px)
    if not pixels:
        return 100.0, 0.0
    mean_diff = float(np.mean(np.concatenate(pixels)))
    # Acceptable motion < 3 px mean diff; > 15 px → score 0
    score = float(np.clip(100.0 - mean_diff * 6.5, 0, 100))
    return score, mean_diff

def image_quality_score(frame_bgr, hulls):
    """
    Returns (score 0-100, sharpness).
    Laplacian variance on ROI as sharpness proxy.
    """
    gray = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY)
    lap  = cv2.Laplacian(gray, cv2.CV_32F)
    pixels = []
    for h in hulls:
        mask = roi_mask(gray.shape, h)
        px = lap[mask > 0]
        if px.size > 0:
            pixels.append(px)
    if not pixels:
        return 0.0, 0.0
    sharpness = float(np.var(np.concatenate(pixels)))
    # Sharp enough if var > 100; saturates at 600
    score = float(np.clip((sharpness / 600.0) * 100.0, 0, 100))
    return score, sharpness

def confidence_score(light, motion, quality):
    """Weighted aggregation."""
    return 0.40*light + 0.35*motion + 0.25*quality

# ═══════════════════════════════════════════════════════════════════════════
#  Drawing helpers
# ═══════════════════════════════════════════════════════════════════════════
def score_color(s):
    if s >= 70:  return C_GREEN
    if s >= 45:  return C_YELLOW
    return C_RED

def bar(img, x, y, width, height, value, color, label, sublabel=""):
    """Horizontal metric bar with label."""
    cv2.rectangle(img, (x, y), (x+width, y+height), (45,45,45), -1)
    fill = int((value/100.0)*width)
    cv2.rectangle(img, (x, y), (x+fill, y+height), color, -1)
    cv2.rectangle(img, (x, y), (x+width, y+height), (90,90,90), 1)
    cv2.putText(img, label, (x, y-6),
                cv2.FONT_HERSHEY_SIMPLEX, 0.46, C_WHITE, 1, cv2.LINE_AA)
    if sublabel:
        cv2.putText(img, sublabel, (x+width+6, y+height-2),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.40, C_GREY, 1, cv2.LINE_AA)

def draw_phase2_panel(img, metrics, fallback):
    h, w = img.shape[:2]
    panel_w = 270
    px = w - panel_w - 10
    py = 70

    # Panel background
    panel = img.copy()
    cv2.rectangle(panel, (px-10, py-10), (w-5, h-50), (12,12,12), -1)
    cv2.addWeighted(panel, 0.70, img, 0.30, 0, img)
    cv2.rectangle(img, (px-10, py-10), (w-5, h-50), (60,60,60), 1)

    # Header
    cv2.putText(img, "PHASE 2  –  SIGNAL ASSESSMENT", (px-8, py+6),
                cv2.FONT_HERSHEY_SIMPLEX, 0.42, C_TEAL, 1, cv2.LINE_AA)
    py += 22
    cv2.line(img, (px-10, py), (w-5, py), (60,60,60), 1)
    py += 12

    light_s, light_lum, light_std = metrics['lighting']
    motion_s, motion_diff         = metrics['motion']
    quality_s, sharpness          = metrics['quality']
    conf_s                        = metrics['confidence']
    hist_conf                     = metrics['hist_conf']

    bw = panel_w - 14

    # ── Lighting ────────────────────────────────────────────────────────
    col = score_color(light_s)
    bar(img, px, py, bw, 14, light_s, col,
        "ILLUMINATION", f"{light_s:.0f}%")
    cv2.putText(img, f"Lum {light_lum:.0f}  Var {light_std:.0f}",
                (px, py+28), cv2.FONT_HERSHEY_SIMPLEX, 0.38, C_GREY, 1, cv2.LINE_AA)
    py += 42

    # ── Motion ──────────────────────────────────────────────────────────
    col = score_color(motion_s)
    bar(img, px, py, bw, 14, motion_s, col,
        "MOTION STABILITY", f"{motion_s:.0f}%")
    mv_label = "Still" if motion_diff < 2 else ("Slight" if motion_diff < 6 else "Moving")
    cv2.putText(img, f"Δpx {motion_diff:.1f}  [{mv_label}]",
                (px, py+28), cv2.FONT_HERSHEY_SIMPLEX, 0.38, C_GREY, 1, cv2.LINE_AA)
    py += 42

    # ── Image Quality ────────────────────────────────────────────────────
    col = score_color(quality_s)
    bar(img, px, py, bw, 14, quality_s, col,
        "IMAGE QUALITY", f"{quality_s:.0f}%")
    q_label = "Sharp" if sharpness > 300 else ("OK" if sharpness > 80 else "Blurry")
    cv2.putText(img, f"Sharpness {sharpness:.0f}  [{q_label}]",
                (px, py+28), cv2.FONT_HERSHEY_SIMPLEX, 0.38, C_GREY, 1, cv2.LINE_AA)
    py += 42

    # ── Confidence ───────────────────────────────────────────────────────
    cv2.line(img, (px-10, py-4), (w-5, py-4), (60,60,60), 1)
    col = score_color(conf_s)
    bar(img, px, py, bw, 18, conf_s, col,
        "SIGNAL CONFIDENCE", f"{conf_s:.1f}%")

    # Threshold line on confidence bar
    tx = px + int((CONFIDENCE_THRESHOLD/100.0)*bw)
    cv2.line(img, (tx, py-2), (tx, py+20), C_YELLOW, 2)
    cv2.putText(img, f"Thresh {CONFIDENCE_THRESHOLD:.0f}",
                (tx-8, py+32), cv2.FONT_HERSHEY_SIMPLEX, 0.36, C_YELLOW, 1, cv2.LINE_AA)
    py += 48

    # ── Mini trend sparkline ─────────────────────────────────────────────
    if len(hist_conf) >= 2:
        spark_h = 36
        spark_pts = []
        for i, v in enumerate(hist_conf):
            sx = px + int(i * (bw / max(len(hist_conf)-1, 1)))
            sy = py + spark_h - int((v/100.0)*spark_h)
            spark_pts.append((sx, sy))
        for i in range(len(spark_pts)-1):
            cv2.line(img, spark_pts[i], spark_pts[i+1], score_color(hist_conf[i]), 1, cv2.LINE_AA)
        cv2.putText(img, "Confidence trend", (px, py-4),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.38, C_GREY, 1, cv2.LINE_AA)
        py += spark_h + 10

    # ── Fallback warning ─────────────────────────────────────────────────
    if fallback:
        warn_y = h - 100
        warn_bg = img.copy()
        cv2.rectangle(warn_bg, (0, warn_y-4), (w, warn_y+52), (0, 0, 160), -1)
        cv2.addWeighted(warn_bg, 0.75, img, 0.25, 0, img)
        cv2.putText(img, "⚠  LOW SIGNAL CONFIDENCE", (12, warn_y+18),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.65, (40, 40, 255), 2, cv2.LINE_AA)
        cv2.putText(img, "Switching to flashlight-assisted contact PPG mode…",
                    (12, warn_y+40), cv2.FONT_HERSHEY_SIMPLEX, 0.46, C_WHITE, 1, cv2.LINE_AA)


def draw_phase1_hud(img, liveness_prog, is_live, fps, phase):
    h, w = img.shape[:2]
    bar_bg = img.copy()
    cv2.rectangle(bar_bg, (0, 0), (w, 55), (10,10,10), -1)
    cv2.addWeighted(bar_bg, 0.55, img, 0.45, 0, img)

    phase_str = "PHASE 1 – HUMAN PRESENCE & SPATIAL MAPPING" if phase == 1 \
                else "PHASE 1 (active)  ›  PHASE 2 – SIGNAL ASSESSMENT"
    cv2.putText(img, phase_str, (10, 20),
                cv2.FONT_HERSHEY_SIMPLEX, 0.46, C_TEAL, 1, cv2.LINE_AA)
    cv2.putText(img, f"FPS {fps:.1f}", (w-90, 20),
                cv2.FONT_HERSHEY_SIMPLEX, 0.46, C_WHITE, 1, cv2.LINE_AA)

    # Liveness bar at bottom
    lv_y = h - 38
    lv_bg = img.copy()
    cv2.rectangle(lv_bg, (0, lv_y-8), (w, h), (10,10,10), -1)
    cv2.addWeighted(lv_bg, 0.55, img, 0.45, 0, img)

    lv_color = C_GREEN if is_live else C_ORANGE
    fill_w = int((liveness_prog/100.0)*(w-20))
    cv2.rectangle(img, (10, lv_y+4), (10+fill_w, lv_y+22), lv_color, -1)
    cv2.rectangle(img, (10, lv_y+4), (w-10, lv_y+22), (160,160,160), 1)
    label = "LIVENESS: VERIFIED ✓" if is_live else f"LIVENESS CHECK  {liveness_prog}%"
    cv2.putText(img, label, (10, lv_y+1),
                cv2.FONT_HERSHEY_SIMPLEX, 0.50, lv_color, 1, cv2.LINE_AA)


# ═══════════════════════════════════════════════════════════════════════════
#  Main
# ═══════════════════════════════════════════════════════════════════════════
WIN_NAME = "Adaptive Contactless Vital Sign Monitoring - Phase 1 & 2"

def main():
    # CAP_DSHOW is the only reliable backend on this machine (MSMF fails with -1072875772)
    cap = cv2.VideoCapture(0, cv2.CAP_DSHOW)
    cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)

    if not cap.isOpened():
        print("ERROR: Cannot open camera.")
        return

    # Validated warmup: keep reading until we get a real, non-empty frame
    print("Warming up camera...")
    warmed = False
    for _ in range(60):  # up to ~2 s
        ok, frame = cap.read()
        if ok and frame is not None and frame.mean() > 1.0:
            warmed = True
            break
        time.sleep(0.033)

    if not warmed:
        print("ERROR: Camera opened but returned no valid frames. Check if another app is using it.")
        cap.release()
        return

    print("Camera ready. Press ESC to exit.")
    cv2.namedWindow(WIN_NAME, cv2.WINDOW_NORMAL)
    cv2.waitKey(1)  # force window to render before entering loop

    # Phase 1 state
    EAR_THRESH    = 0.22
    EAR_OPEN      = 0.27
    is_live       = False
    liveness_prog = 0
    eyes_closed   = False
    prev_nose     = None
    motion_score_p1 = 0

    # Phase tracking
    phase         = 1   # becomes 2 once liveness verified
    ts_ms         = 0
    prev_time     = time.time()
    fps           = 0.0

    # Phase 2 state
    prev_gray     = None
    hist_conf     = deque(maxlen=60)  # ~2 s at 30 fps

    while cap.isOpened():
        ok, frame = cap.read()
        if not ok or frame is None:
            continue

        h, w = frame.shape[:2]

        # ── FPS ──────────────────────────────────────────────────────────
        now = time.time()
        fps = 0.9*fps + 0.1*(1.0/max(now-prev_time, 1e-6))
        prev_time = now

        # ── MediaPipe ────────────────────────────────────────────────────
        rgb    = np.ascontiguousarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
        mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        ts_ms += 33
        result = landmarker.detect_for_video(mp_img, ts_ms)

        overlay = frame.copy()
        curr_gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)

        # Default hulls (empty until face found)
        hulls = []
        fallback = False

        if result.face_landmarks:
            lm = result.face_landmarks[0]

            # ── PHASE 1 overlays (always active) ─────────────────────────
            draw_mesh(frame, lm, w, h)

            xs = [int(p.x*w) for p in lm]
            ys = [int(p.y*h) for p in lm]
            x1, y1, x2, y2 = min(xs), min(ys), max(xs), max(ys)
            pad = 12
            cv2.rectangle(frame, (x1-pad,y1-pad), (x2+pad,y2+pad), C_GREEN, 2, cv2.LINE_AA)
            cv2.putText(frame, "Face Detected", (x1-pad, y1-pad-8),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.52, C_GREEN, 1, cv2.LINE_AA)

            fore   = lm_px(lm, FOREHEAD_IDX,    w, h)
            lcheek = lm_px(lm, LEFT_CHEEK_IDX,  w, h)
            rcheek = lm_px(lm, RIGHT_CHEEK_IDX, w, h)
            fh = cv2.convexHull(fore)
            lh = cv2.convexHull(lcheek)
            rh = cv2.convexHull(rcheek)
            hulls = [fh, lh, rh]

            cv2.fillPoly(overlay, [fh], C_ORANGE)
            cv2.fillPoly(overlay, [lh], C_BLUE)
            cv2.fillPoly(overlay, [rh], C_BLUE)
            cv2.polylines(frame, [fh], True, (50,160,255), 2, cv2.LINE_AA)
            cv2.polylines(frame, [lh], True, (100,100,255), 2, cv2.LINE_AA)
            cv2.polylines(frame, [rh], True, (100,100,255), 2, cv2.LINE_AA)
            cv2.addWeighted(overlay, 0.32, frame, 0.68, 0, frame)

            # ROI labels
            cv2.putText(frame, "Forehead",
                        (int(lm[10].x*w)-28, int(lm[10].y*h)-12),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.40, (60,180,255), 1, cv2.LINE_AA)
            cv2.putText(frame, "L-Cheek",
                        (int(lm[205].x*w)-10, int(lm[205].y*h)+14),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.38, (130,130,255), 1, cv2.LINE_AA)
            cv2.putText(frame, "R-Cheek",
                        (int(lm[425].x*w)-10, int(lm[425].y*h)+14),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.38, (130,130,255), 1, cv2.LINE_AA)

            # ── Liveness (Phase 1 & Continuous) ──
            planarity = check_planarity(lm)
            is_flat = planarity < 0.005 # empirical threshold for flatness

            if is_flat:
                liveness_prog = 0
                is_live = False
                phase = 1
            else:
                leye = lm_px(lm, LEFT_EYE_IDX,  w, h)
                reye = lm_px(lm, RIGHT_EYE_IDX, w, h)
                avg_ear = (ear(leye) + ear(reye)) / 2.0
                
                # Strict blink transition: Eyes must go below THRESH, then back above OPEN
                if avg_ear < EAR_THRESH:
                    eyes_closed = True
                elif avg_ear > EAR_OPEN and eyes_closed:
                    # Registered a full blink!
                    liveness_prog = min(100, liveness_prog + 50)
                    eyes_closed = False

                nose = lm[1]
                curr_nose = (int(nose.x*w), int(nose.y*h))
                if prev_nose:
                    d = hypot(curr_nose[0]-prev_nose[0], curr_nose[1]-prev_nose[1])
                    if 0.5 < d < 6.0:
                        motion_score_p1 += d
                        if motion_score_p1 > 40:
                            # Prevent screen/photo shake spoofing by capping motion to 50%
                            if liveness_prog < 50:
                                liveness_prog = min(50, liveness_prog + 2)
                            else:
                                motion_score_p1 = 0
                prev_nose = curr_nose
                if liveness_prog >= 100:
                    is_live = True
                    if phase == 1:
                        phase = 2

            # ── Phase 2 metrics ───────────────────────────────────────────
            if phase == 2:
                ls, lum, lstd      = lighting_score(frame, hulls)
                ms, mdiff          = motion_score_fn(prev_gray, curr_gray, hulls)
                qs, sharp          = image_quality_score(frame, hulls)
                cs                 = confidence_score(ls, ms, qs)
                hist_conf.append(cs)
                fallback           = cs < CONFIDENCE_THRESHOLD

                metrics = {
                    'lighting':   (ls, lum, lstd),
                    'motion':     (ms, mdiff),
                    'quality':    (qs, sharp),
                    'confidence': cs,
                    'hist_conf':  list(hist_conf),
                }
                draw_phase2_panel(frame, metrics, fallback)

        prev_gray = curr_gray.copy()

        # ── HUD (always last so it's on top) ─────────────────────────────
        draw_phase1_hud(frame, liveness_prog, is_live, fps, phase)

        cv2.imshow(WIN_NAME, frame)
        key = cv2.waitKey(1) & 0xFF
        if key == 27 or cv2.getWindowProperty(WIN_NAME, cv2.WND_PROP_VISIBLE) < 1:
            break

    cap.release()
    cv2.destroyAllWindows()

if __name__ == "__main__":
    main()
