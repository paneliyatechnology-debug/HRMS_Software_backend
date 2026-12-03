#!/bin/sh
set -e

export FACE_SERVICE_URL="${FACE_SERVICE_URL:-http://127.0.0.1:8001}"
export FACE_SERVICE_SECRET="${FACE_SERVICE_SECRET:-hrms-face-internal-secret}"
export FACE_ENCRYPTION_KEY="${FACE_ENCRYPTION_KEY:-hrms-face-biometric-encryption-key-2026}"
export FACE_SERVICE_MANAGED="true"

echo "[Startup] Starting Python Face Recognition service on 127.0.0.1:8001..."
(
  cd /app/face-service
  exec /opt/face-venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8001 --workers 1
) &

# Wait up to 15s for Python face-service /health before starting NestJS
i=0
while [ "$i" -lt 30 ]; do
  if /opt/face-venv/bin/python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8001/health', timeout=1)" >/dev/null 2>&1; then
    echo "[Startup] Python Face Recognition service is healthy."
    break
  fi
  i=$((i + 1))
  sleep 0.5
done

echo "[Startup] Starting NestJS HRMS Backend..."
exec node dist/main.js
