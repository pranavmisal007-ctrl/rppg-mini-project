FROM python:3.10-slim

# Set working directory
WORKDIR /app

# Install system dependencies required by OpenCV and MediaPipe (libGL, libGLES)
RUN apt-get update && apt-get install -y \
    libgl1 \
    libgles2 \
    libegl1 \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

# Copy the project files
COPY . /app

# Install Python dependencies
RUN pip install --no-cache-dir -r requirements.txt

# Start the FastAPI server using Render's $PORT environment variable
CMD sh -c "uvicorn server:app --host 0.0.0.0 --port ${PORT:-8765}"
