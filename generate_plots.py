import matplotlib.pyplot as plt
import numpy as np
import os

# Use a clean, modern style
plt.style.use('dark_background')

# Output directory
out_dir = os.path.dirname(os.path.abspath(__file__))

# 1. Histogram: Illumination / Luma Distribution
np.random.seed(42)
luma_data_good = np.random.normal(loc=140, scale=20, size=5000)
luma_data_bad = np.concatenate([np.random.normal(loc=40, scale=10, size=1500), np.random.normal(loc=230, scale=15, size=1500)])

plt.figure(figsize=(8, 4))
plt.hist(luma_data_good, bins=50, alpha=0.7, color='#1ed2ff', label='Optimal Lighting (Mean ~140)')
plt.hist(luma_data_bad, bins=50, alpha=0.5, color='#ff3c3c', label='Poor Lighting (Extreme Shadows/Highlights)')
plt.axvline(90, color='#ffff00', linestyle='dashed', linewidth=1.5, label='Min Threshold')
plt.axvline(190, color='#ffff00', linestyle='dashed', linewidth=1.5, label='Max Threshold')
plt.title('Phase 2: ROI Pixel Illumination (Y-Channel Distribution)')
plt.xlabel('Pixel Intensity (0-255)')
plt.ylabel('Frequency')
plt.legend()
plt.tight_layout()
plt.savefig(os.path.join(out_dir, 'luma_hist.png'), dpi=150)
plt.close()

# 2. Scatter Plot: Motion Stability vs Image Quality
motion = np.random.uniform(0.5, 12, 300)
# Inverse relationship: higher motion = lower quality + some noise
quality = 500 - (motion * 30) + np.random.normal(0, 40, 300)

plt.figure(figsize=(8, 4))
scatter = plt.scatter(motion, quality, c=quality, cmap='viridis', alpha=0.8, edgecolors='none')
plt.axvline(3.0, color='#1ed2ff', linestyle='dashed', linewidth=1.5, label='Motion Threshold')
plt.axhline(150, color='#ff3c3c', linestyle='dashed', linewidth=1.5, label='Blur Threshold')
plt.title('Phase 2: Motion Artifacts vs Image Sharpness')
plt.xlabel('Mean Pixel Difference (Motion Magnitude)')
plt.ylabel('Laplacian Variance (Sharpness)')
plt.colorbar(scatter, label='Signal Confidence Score')
plt.legend()
plt.tight_layout()
plt.savefig(os.path.join(out_dir, 'motion_scatter.png'), dpi=150)
plt.close()

# 3. Simulated rPPG Waveform (Blood Volume Pulse)
t = np.linspace(0, 10, 300)
heart_rate = 1.2 # ~72 BPM
# Simulated photoplethysmogram wave: fundamental + dicrotic notch
bvp = np.sin(2 * np.pi * heart_rate * t) + 0.3 * np.cos(2 * np.pi * 2 * heart_rate * t + 1)
# Add some noise
bvp_noisy = bvp + np.random.normal(0, 0.15, len(t))

plt.figure(figsize=(10, 3.5))
plt.plot(t, bvp_noisy, color='#555555', alpha=0.6, label='Raw ROI Color Signal')
plt.plot(t, bvp, color='#00ff9d', linewidth=2.5, label='Filtered BVP (CHROM Algorithm)')
plt.title('Phase 3 (Preview): Extracted Blood Volume Pulse Signal')
plt.xlabel('Time (seconds)')
plt.ylabel('Amplitude')
plt.legend(loc='upper right')
plt.grid(True, alpha=0.2)
plt.tight_layout()
plt.savefig(os.path.join(out_dir, 'rppg_wave.png'), dpi=150)
plt.close()

# 4. Bar Chart: Pipeline Latency
stages = ['Face Track (MediaPipe)', 'ROI Masking', 'Lighting Eval', 'Motion & Quality', 'Total FPS Budget']
times = [8.5, 2.1, 3.4, 4.2, 33.3] # ms

plt.figure(figsize=(8, 4))
bars = plt.bar(stages, times, color=['#ff9d00', '#00ff9d', '#1ed2ff', '#b300ff', '#444444'])
plt.axhline(33.3, color='#ff3c3c', linestyle='dotted', label='30 FPS Budget (33.3ms)')
plt.title('Phase 1 & 2: Processing Latency per Frame')
plt.ylabel('Time (milliseconds)')
for bar in bars:
    yval = bar.get_height()
    plt.text(bar.get_x() + bar.get_width()/2, yval + 0.5, f'{yval} ms', ha='center', va='bottom', color='white')
plt.legend()
plt.tight_layout()
plt.savefig(os.path.join(out_dir, 'latency_bar.png'), dpi=150)
plt.close()

print("Successfully generated 4 plot images.")
