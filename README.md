# Adaptive Contactless Vital Sign Monitoring (rPPG)

This project is a real-time computer vision and deep learning interface for a smartphone-based health monitoring platform. It uses Remote Photoplethysmography (rPPG) to measure vital signs (like heart rate, SpO2, HRV, and Stress) entirely contact-free by detecting micro-color changes in the human face caused by blood flow.

## 🚀 Project Overview

The architecture is built on a client-server model:
- **Frontend:** A modern, highly responsive Next.js application designed with Tailwind CSS, utilizing WebSockets for real-time video and data streaming. It features dynamic state transitions based on signal quality and motion.
- **Backend:** A high-performance Python FastAPI server that handles video capture, MediaPipe-based spatial mapping, traditional signal assessment, and deep-learning-based rPPG inference using a custom-trained **PhysNet** PyTorch model.

The monitoring pipeline operates in three continuous, gating phases to ensure maximum accuracy and reject environmental noise or spoofing attempts.

---

## 🔬 The 3-Phase Architecture

### Phase 1: Human Presence and Spatial Mapping
The goal of Phase 1 is to locate the user, map their facial structure, select the optimal skin regions for rPPG analysis, and ensure the camera is looking at a real, live human (anti-spoofing).

*   **Face Detection & Tracking:** Utilizes Google's **MediaPipe Tasks API** (`FaceLandmarker`) for a robust 468-point 3D face mesh.
*   **Region of Interest (ROI) Selection:** Extracts polygonal convex hulls around the forehead, left cheek, and right cheek.
*   **Anti-Spoofing & Liveness:** 
    *   **Blink Detection (EAR):** Tracks the Eye Aspect Ratio to detect blinks.
    *   **Micro-motion Tracking:** Analyzes natural drift of the nose tip.
    *   **3D Planarity Check:** Fits a plane to the 3D landmarks to detect if a flat photo or phone screen is being presented instead of a real 3D face.

### Phase 2: Signal Quality and Environmental Assessment
Once a live face is locked in, Phase 2 continuously evaluates whether the lighting and movement conditions are good enough to run complex rPPG algorithms.

*   **Illumination:** Analyzes the YCrCb color space to penalize extreme under/over-exposure and check lighting uniformity.
*   **Motion Stability:** Calculates absolute pixel differences across frames in the ROI.
*   **Sharpness:** Uses Laplacian variance to reject blurry frames.
*   **3-Layer Motion Gate:**
    *   **Layer 1:** Drops heavily corrupted individual frames from entering the buffer.
    *   **Layer 2:** Pauses inference entirely if peak motion across the 128-frame window exceeds thresholds.
    *   **Layer 3:** Rejects updating the final tracker if any gross motion was flagged during processing.

### Phase 3: Vital Sign Extraction (DeepPhys/PhysNet)
Phase 3 runs deep-learning inference to extract the Blood Volume Pulse (BVP) and compute the heart rate.

*   **PhysNet Inference:** A 3D-CNN (PhysNet) processes spatial-temporal blocks of 128 DiffNormalized frames to extract raw BVP signals.
*   **Advanced Signal Processing:**
    *   **Harmonic De-aliasing:** A custom Welch periodogram analyzer ensures that strong 2nd harmonics (e.g., 150 BPM) are correctly halved to their fundamental frequency (e.g., 75 BPM).
    *   **Multi-ROI Pulse Coherence:** Extracts signals from the forehead and both cheeks independently. If the signals do not agree within a narrow BPM tolerance, it implies noise and rejects the reading.
*   **Kalman HR Tracking:** A 2D Kalman filter (tracking `bpm` and `bpm_velocity`) tracks the heart rate smoothly over time, weighted by Signal-to-Noise Ratio (SNR) confidence, preventing sudden unrealistic jumps (e.g., 60 → 150 → 60).

---

## 🛠️ Technology Stack

*   **Frontend:** Next.js (React), Tailwind CSS, Lucide Icons, WebSockets.
*   **Backend:** Python, FastAPI, Uvicorn, WebSockets.
*   **Computer Vision:** OpenCV (`cv2`), MediaPipe.
*   **Deep Learning:** PyTorch, PhysNet (Custom 3D-CNN architecture).
*   **Signal Processing:** SciPy (Welch FFT, Butterworth Bandpass Filters, Detrending), NumPy.

---

## ⚙️ Setup and Installation

### Prerequisites
*   Python 3.10+
*   Node.js 18+

### 1. Backend Setup
Navigate to the project root and install the Python dependencies:

```bash
pip install fastapi uvicorn opencv-python mediapipe numpy scipy torch torchvision
```
*(Ensure PyTorch is installed with CUDA support if you have a compatible GPU, though the model can run on CPU).*

Start the FastAPI server:
```bash
python server.py
```
*The server will start on `ws://localhost:8765`.*

### 2. Frontend Setup
Navigate to the frontend directory:
```bash
cd rppg-frontend
npm install
```

Start the development server:
```bash
npm run dev
```
*The web interface will be accessible at `http://localhost:3000`.*

---

## 📊 Roadmap & Future Improvements
*   Integration of diverse public datasets (MMPD, UBFC-rPPG, PURE, SCAMPS) for better generalization across varying skin tones and lighting conditions.
*   Conversion of the PyTorch model to INT8 TFLite for edge-deployment directly on mobile devices.
*   Advanced spoofing dataset fine-tuning (CelebA-Spoof, OULU-NPU).
