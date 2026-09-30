import cv2
import time

def test_camera():
    backends = [
        ("MSMF (Default)", cv2.CAP_MSMF),
        ("DSHOW", cv2.CAP_DSHOW),
    ]
    
    fourccs = [
        None, # Default
        'MJPG',
        'YUYV',
        'YUY2'
    ]

    for name, backend in backends:
        for codec in fourccs:
            print(f"\n--- Testing Backend: {name}, Codec: {codec} ---")
            cap = cv2.VideoCapture(0, backend)
            
            if not cap.isOpened():
                print("Failed to open camera.")
                continue
                
            if codec is not None:
                cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*codec))
                
            # Allow some warmup
            time.sleep(1)
            
            success_count = 0
            for _ in range(10):
                success, frame = cap.read()
                if success and frame is not None:
                    success_count += 1
                    
            if success_count > 0:
                print(f"SUCCESS! {name} with codec {codec} captured {success_count}/10 frames successfully.")
                print(f"Frame shape: {frame.shape}")
                cap.release()
                return # Stop after finding the first working config
            else:
                print("Failed to capture any frames.")
            
            cap.release()

if __name__ == "__main__":
    test_camera()
