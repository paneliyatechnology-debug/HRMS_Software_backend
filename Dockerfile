FROM node:22-bookworm-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# System dependencies for Python, OpenCV, and MediaPipe
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip python3-venv \
    libgl1 libegl1 libgles2 libglib2.0-0 libsm6 libxext6 libxrender1 libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python Face Service dependencies into /opt/face-venv
RUN python3 -m venv /opt/face-venv \
    && /opt/face-venv/bin/pip install --upgrade pip \
    && /opt/face-venv/bin/pip install \
       fastapi uvicorn python-multipart opencv-python-headless mediapipe onnxruntime numpy cryptography

# Install Node.js dependencies and build NestJS backend
COPY package*.json ./
RUN npm ci

COPY tsconfig*.json ./
COPY nest-cli.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# Copy Python Face Service (app + pretrained models), assets, and startup script
COPY assets ./assets
COPY face-service ./face-service
COPY start.sh ./start.sh
RUN chmod +x ./start.sh

ENV FACE_SERVICE_URL=http://127.0.0.1:8001

CMD ["sh", "./start.sh"]
