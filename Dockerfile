FROM python:3.10-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    GLOG_minloglevel=2 \
    TF_CPP_MIN_LOG_LEVEL=2

WORKDIR /app

# System libraries required by OpenCV and MediaPipe (libGL, libGLES, libEGL, glib)
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libgles2 \
    libegl1 \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

# Dependencies first, so code changes don't reinstall them
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY . .

# Render supplies $PORT. One worker: each scan session holds its own landmarker and CPU budget.
CMD sh -c "uvicorn server:app --host 0.0.0.0 --port ${PORT:-8765} --workers 1"
