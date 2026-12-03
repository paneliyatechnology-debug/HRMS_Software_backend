#!/bin/sh
set -e

export FACE_SERVICE_URL="${FACE_SERVICE_URL:-http://127.0.0.1:8001}"
export FACE_SERVICE_SECRET="${FACE_SERVICE_SECRET:-hrms-face-internal-secret}"
export FACE_ENCRYPTION_KEY="${FACE_ENCRYPTION_KEY:-hrms-face-biometric-encryption-key-2026}"

echo "[Startup] Starting Python Face Recognition service on 127.0.0.1:8001..."
(
  cd /app/face-service
  /opt/face-venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8001 --workers 1
) &

echo "[Startup] Starting NestJS HRMS Backend..."
exec node dist/main.js
