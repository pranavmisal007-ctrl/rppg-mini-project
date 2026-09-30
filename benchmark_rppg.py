import cv2
import numpy as np
import time
import torch
import os
import sys

sys.path.append(os.path.join(os.path.dirname(__file__), 'Rppg-Model-Updated'))

from rppg import (
    RPPG_CONFIG,
    diff_normalize_data, 
    process_bvp_segment, 
    resample_signal_to_uniform_grid,
    estimate_hr_welch,
    TemporalHRTracker
)
from neural_methods.model.PhysNet import PhysNet_padding_Encoder_Decoder_MAX
import phase1_tracker as p1

def run_benchmark(video_path, gt_hr_path=None):
    print(f"Starting Benchmark on {video_path}")
    
    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    print(f"Using device: {device}")
    
    # Init Model
    physnet_model = PhysNet_padding_Encoder_Decoder_MAX(frames=RPPG_CONFIG["model_frames"]).to(device)
    model_path = os.path.join(os.path.dirname(__file__), 'Rppg-Model-Updated', 'final_model_release', RPPG_CONFIG["model_checkpoint"])
    physnet_model.load_state_dict(torch.load(model_path, map_location=device))
    physnet_model.eval()
    
    cap = cv2.VideoCapture(video_path)
    fps = cap.get(cv2.CAP_PROP_FPS)
    if fps == 0 or np.isnan(fps):
        fps = 30.0
        
    print(f"Video FPS: {fps}")
    
    rgb_buffer = []
    ts_buffer = []
    hr_tracker = TemporalHRTracker(maxlen=10)
    
    frame_idx = 0
    predictions = []
    
    # Process frames
    while cap.isOpened():
        ret, frame = cap.read()
        if not ret:
            break
            
        h, w = frame.shape[:2]
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        
        # Simulated monotonic timestamp
        current_ts = frame_idx / fps
        
        # Face detection
        import mediapipe as mp
        mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        result = p1.landmarker.detect(mp_img)
        
        if result.face_landmarks:
            lm = result.face_landmarks[0]
            xs = [int(p.x*w) for p in lm]
            ys = [int(p.y*h) for p in lm]
            x1, y1, x2, y2 = min(xs), min(ys), max(xs), max(ys)
            pad = 12
            x1 = max(0, x1 - pad)
            y1 = max(0, y1 - pad)
            x2 = min(w, x2 + pad)
            y2 = min(h, y2 + pad)
            face_crop = frame[y1:y2, x1:x2]
            face_128 = cv2.resize(cv2.cvtColor(face_crop, cv2.COLOR_BGR2RGB), (128, 128))
            
            rgb_buffer.append(face_128)
            ts_buffer.append(current_ts)
            
            # Keep buffer size at target
            if len(rgb_buffer) > RPPG_CONFIG["model_frames"]:
                rgb_buffer.pop(0)
                ts_buffer.pop(0)
                
            if len(rgb_buffer) == RPPG_CONFIG["model_frames"]:
                if frame_idx % int(fps * RPPG_CONFIG["inference_interval_seconds"]) == 0:
                    frames_arr = np.array(rgb_buffer, dtype=np.float32)
                    diff_frames = diff_normalize_data(frames_arr)
                    tensor_frames = torch.from_numpy(np.transpose(diff_frames, (3, 0, 1, 2))).unsqueeze(0).to(device)
                    
                    with torch.no_grad():
                        rPPG, _, _, _ = physnet_model(tensor_frames)
                        
                    bvp = rPPG.squeeze().cpu().numpy()
                    timestamps = np.array(ts_buffer)[1:]
                    uniform_bvp = resample_signal_to_uniform_grid(timestamps, bvp, RPPG_CONFIG["target_fps"])
                    filtered_bvp = process_bvp_segment(uniform_bvp, RPPG_CONFIG["target_fps"])
                    
                    hr_result = estimate_hr_welch(filtered_bvp, RPPG_CONFIG["target_fps"])
                    hr_tracker.add_estimate(hr_result["bpm"], hr_result["confidence"])
                    
                    predicted_bpm = hr_tracker.get_stable_bpm()
                    print(f"Time: {current_ts:.1f}s | HR: {predicted_bpm:.1f} BPM | Conf: {hr_result['confidence']:.2f}")
                    predictions.append(predicted_bpm)
                    
        frame_idx += 1
        
    cap.release()
    print("Benchmark complete!")
    if gt_hr_path:
        print("Note: Ground truth comparison requires synchronized PPG dataset logic.")

if __name__ == "__main__":
    if len(sys.argv) > 1:
        run_benchmark(sys.argv[1])
    else:
        print("Usage: python benchmark_rppg.py <path_to_video.mp4>")
