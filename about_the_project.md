# Adaptive Contactless Vital Sign Monitoring (rPPG)

This project is a real-time computer vision interface for a smartphone-based health monitoring platform. It uses Remote Photoplethysmography (rPPG) to measure vital signs (like heart rate) entirely contact-free by detecting micro-color changes in the human face caused by blood flow.

The project is currently divided into two core initial phases designed to validate the user and assess environmental conditions before extracting the actual physiological signals.

---

## Phase 1: Human Presence and Spatial Mapping
The goal of Phase 1 is to locate the user, map their facial structure, select the optimal skin regions for rPPG analysis, and ensure the camera is looking at a real, live human (anti-spoofing).

### 1. Face Detection & Landmark Tracking
- **Logic:** The system utilizes Google's **MediaPipe Tasks API** (`FaceLandmarker`) running in `VIDEO` mode. This provides a robust, lightweight 468-point 3D face mesh.
- **Visuals:** A bounding box is drawn using the min/max coordinates of the mesh to verify tracking, and the inner connections of the mesh are tessellated and drawn to map the facial topography.

### 2. Region of Interest (ROI) Selection
- **Logic:** For rPPG, the strongest pulsatile signals are found on the forehead and the upper cheeks, where the skin is relatively thin and capillary density is high.
- **Implementation:** We extract specific subsets of the 468 landmarks (e.g., indices `[10, 109, 67, ...]` for the forehead) to create polygonal convex hulls around the left cheek, right cheek, and forehead.
- **Visuals:** These areas are highlighted with color-coded, semi-transparent overlays (Forehead = Orange, Cheeks = Blue).

### 3. Liveness Detection (Anti-Spoofing)
To ensure the camera isn't just pointing at a photograph or a screen, the system calculates a "Liveness Progress" score from 0% to 100% using two biological cues:
- **Blink Detection (EAR):** The system calculates the Eye Aspect Ratio (EAR) using Euclidean distances between specific eye landmarks. If the ratio drops below `0.22` for multiple frames, a blink is registered. **Blinks are a strong liveness signal and can push the score all the way to 100%.**
- **Micro-motion Tracking:** Even when standing still, humans exhibit microscopic head movements. The system tracks the nose tip (landmark `1`). If it detects natural drift (between 0.5 and 6.0 pixels), it adds to the liveness score. **To prevent spoofing via shaking a static photo or phone screen, the micro-motion score is strictly capped at 50%.**
- **Visuals:** A progress bar fills up at the bottom of the screen. Once it hits 100% (which strictly requires at least one blink), liveness is verified, and the system automatically transitions to Phase 2.

---

## Phase 2: Signal Quality and Environmental Assessment
Once a live face is locked in, Phase 2 evaluates whether the lighting and movement conditions are actually good enough to run complex rPPG algorithms (like CHROM or POS) accurately. 

### 1. Illumination & Lighting Evaluation
- **Logic:** The system converts the ROI pixels from the BGR color space to **YCrCb**. The `Y` channel represents luma (brightness).
- **Implementation:** It calculates the `mean` and `standard deviation (variance)` of the luma across all ROI pixels. 
- **Scoring:** The ideal mean luma is between `90` and `190`. It heavily penalizes extreme under-exposure (< 40) or over-exposure (> 240). The standard deviation acts as a "uniformity" check (lower variance means fewer harsh shadows).

![Illumination Distribution Histogram](luma_hist.png)

### 2. Motion Stability Assessment
- **Logic:** rPPG algorithms are extremely sensitive to motion artifacts. The subject must remain relatively still.
- **Implementation:** The system takes the absolute difference (`cv2.absdiff`) between the current grayscale frame and the previous grayscale frame, strictly within the isolated ROI masks. 
- **Scoring:** It calculates the mean pixel difference. A difference of `< 2` pixels is considered perfectly still. Differences `> 15` pixels drop the score to 0.

### 3. Image Quality (Sharpness) Score
- **Logic:** A blurry or out-of-focus camera will destroy the micro-color gradients needed for rPPG.
- **Implementation:** The system computes the **Laplacian variance** (`cv2.Laplacian`) of the grayscale ROI pixels. The Laplacian operator highlights regions of rapid intensity change (edges). High variance = high sharpness.
- **Scoring:** A variance above `300` is considered sharp, while anything below `80` is flagged as blurry.

### 4. Overall Signal Confidence Score & Adaptive Fallback
- **Logic:** The individual metrics are aggregated into a weighted total confidence score (`40% Lighting + 35% Motion + 25% Image Quality`).
- **Trend & Thresholds:** A 2-second rolling sparkline charts the confidence trend. 
- **Adaptive Fallback:** If the total confidence score drops below `45%`, the environment is deemed unsuitable for contactless rPPG. The system triggers a bright red warning banner, indicating it is automatically falling back to a "flashlight-assisted contact PPG mode" (where the user places their finger over the camera and flash).

![Motion vs Sharpness Scatter Plot](motion_scatter.png)

---

## Technical Stack Constraints
- **OpenCV (`cv2`):** Used for camera interfacing (`CAP_DSHOW`), color space conversions, image diffing, Laplacian filters, and drawing the Heads-Up Display (HUD).
- **MediaPipe (`mp.tasks`):** Exclusively used for Phase 1 localization, tracking, and providing the 468-point spatial mapping.
- **NumPy (`np`):** Used extensively in Phase 2 for slicing pixel arrays, calculating standard deviations, means, and variances across the isolated ROIs at high speeds.

![Pipeline Processing Latency](latency_bar.png)

---

## Phase 3 (Preview): Signal Extraction & Filtering
Once Phase 2 validates that the signal confidence is consistently high, the system will enter Phase 3 to extract the Blood Volume Pulse (BVP) and compute the heart rate.

![Extracted BVP Signal Waveform](rppg_wave.png)
