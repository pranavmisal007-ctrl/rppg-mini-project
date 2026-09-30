import cv2

def test_cameras():
    print("Testing camera indices...")
    for i in range(5):
        cap = cv2.VideoCapture(i)
        if cap.isOpened():
            success, frame = cap.read()
            if success:
                print(f"Camera index {i} is WORKING! Frame size: {frame.shape}")
            else:
                print(f"Camera index {i} opened, but returned EMPTY frames.")
            cap.release()
        else:
            print(f"Camera index {i} could not be opened.")

if __name__ == "__main__":
    test_cameras()
