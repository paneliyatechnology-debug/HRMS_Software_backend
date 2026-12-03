import base64
import hashlib
import hmac
import json
import os
from cryptography.fernet import Fernet
from fastapi import Header, HTTPException


def _get_fernet() -> Fernet:
    raw = os.getenv("FACE_ENCRYPTION_KEY", "hrms-default-biometric-dev-key-change-in-prod").encode("utf-8")
    digest = hashlib.sha256(raw).digest()
    key = base64.urlsafe_b64encode(digest)
    return Fernet(key)


def encrypt_embeddings(vectors: list[list[float]]) -> str:
    payload = json.dumps(vectors, separators=(",", ":")).encode("utf-8")
    return _get_fernet().encrypt(payload).decode("utf-8")


def decrypt_embeddings(token_or_json: str) -> list[list[float]]:
    text = (token_or_json or "").strip()
    if not text:
        return []
    if text.startswith("["):
        parsed = json.loads(text)
    else:
        raw = _get_fernet().decrypt(text.encode("utf-8")).decode("utf-8")
        parsed = json.loads(raw)
    if not isinstance(parsed, list) or not parsed:
        return []
    if isinstance(parsed[0], list):
        return [[float(x) for x in vec] for vec in parsed if isinstance(vec, list) and len(vec) >= 64]
    if len(parsed) >= 64:
        return [[float(x) for x in parsed]]
    return []


def verify_internal_secret(x_face_service_secret: str | None = Header(default=None)) -> None:
    expected = os.getenv("FACE_SERVICE_SECRET", "").strip()
    if not expected:
        return
    if not x_face_service_secret or not hmac.compare_digest(x_face_service_secret, expected):
        raise HTTPException(status_code=401, detail="Unauthorized internal face service request.")
