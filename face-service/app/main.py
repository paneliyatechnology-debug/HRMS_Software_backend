from __future__ import annotations

import json
import os
import time
from contextlib import asynccontextmanager
from typing import Any

import numpy as np
from fastapi import Depends, FastAPI, File, Form, HTTPException, UploadFile

from .engine import EMBEDDING_VERSION, FaceEngine
from .security import decrypt_embeddings, encrypt_embeddings, verify_internal_secret

_engine: FaceEngine | None = None
# In-memory vectorized company embedding cache:
# company_id:cache_version -> (expires_at, employee_ids_array, embeddings_matrix_Nx128)
_company_cache: dict[str, tuple[float, list[str], np.ndarray]] = {}


def get_engine() -> FaceEngine:
    if _engine is None:
        raise HTTPException(status_code=503, detail="Face recognition models are still loading.")
    return _engine


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _engine
    _engine = FaceEngine()
    print(f"[FaceService] Loaded MediaPipe + SFace + MiniFASNetV2 in {_engine.startup_ms} ms")
    yield
    _engine = None
    _company_cache.clear()


app = FastAPI(title="HRMS Face Recognition Service", version="1.0.0", lifespan=lifespan)


def _cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.dot(a, b))


def _parse_company_profiles(raw_json: str) -> list[tuple[str, list[np.ndarray]]]:
    items = json.loads(raw_json) if raw_json else []
    parsed: list[tuple[str, list[np.ndarray]]] = []
    for item in items:
        emp_id = str(item.get("employeeId") or "")
        enc = str(item.get("encryptedEmbeddings") or "")
        if not emp_id or not enc:
            continue
        vecs = decrypt_embeddings(enc)
        if not vecs:
            continue
        np_vecs = [np.asarray(v, dtype=np.float32) for v in vecs]
        parsed.append((emp_id, np_vecs))
    return parsed


@app.get("/health")
def health():
    return {
        "ok": _engine is not None,
        "embeddingVersion": EMBEDDING_VERSION,
        "startupMs": _engine.startup_ms if _engine else None,
        "models": ["mediapipe-face-landmarker", "opencv-sface-2021dec", "minifasnet-v2"],
    }


@app.post("/analyze-frame", dependencies=[Depends(verify_internal_secret)])
async def analyze_frame(
    image: UploadFile = File(...),
    check_liveness: bool = Form(default=True),
):
    t0 = time.perf_counter()
    engine = get_engine()
    raw = await image.read()
    try:
        bgr = engine.decode_image(raw)
    except ValueError as err:
        return {"ok": False, "code": "INVALID_IMAGE", "message": str(err)}

    res = engine.analyze(bgr, require_embedding=False, check_liveness=check_liveness)
    return {
        "ok": res.ok,
        "code": res.code,
        "message": res.message,
        "faceCount": res.face_count,
        "box": res.box,
        "brightness": res.brightness,
        "sharpness": res.sharpness,
        "yaw": res.yaw,
        "ear": res.ear,
        "livenessStatus": res.liveness_status,
        "livenessScore": res.liveness_score,
        "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
    }


@app.post("/enroll", dependencies=[Depends(verify_internal_secret)])
async def enroll(
    images: list[UploadFile] = File(...),
    company_id: str = Form(...),
    employee_id: str = Form(...),
    existing_company_profiles: str = Form(default="[]"),
    skip_liveness: bool = Form(default=False),
):
    t0 = time.perf_counter()
    engine = get_engine()
    if not images:
        raise HTTPException(status_code=400, detail="At least one face image is required.")

    vectors: list[np.ndarray] = []
    yaws: list[float] = []
    ears: list[float] = []
    liveness_scores: list[float] = []
    sharpness_vals: list[float] = []
    brightness_vals: list[float] = []

    for idx, up in enumerate(images[:5]):
        raw = await up.read()
        try:
            bgr = engine.decode_image(raw)
        except ValueError as err:
            raise HTTPException(status_code=400, detail=f"Sample {idx + 1}: {err}")

        res = engine.analyze(
            bgr,
            require_embedding=True,
            check_liveness=not skip_liveness,
            require_frontal=(idx == 0),
        )
        if not res.ok or not res.embedding:
            raise HTTPException(status_code=400, detail=res.message)
        if not skip_liveness and res.liveness_status == "fake":
            raise HTTPException(status_code=400, detail="Fake face detected.")

        vectors.append(np.asarray(res.embedding, dtype=np.float32))
        yaws.append(res.yaw)
        ears.append(res.ear)
        liveness_scores.append(res.liveness_score)
        sharpness_vals.append(res.sharpness)
        brightness_vals.append(res.brightness)

    # Check multi-frame anti-static / replay protection when 2+ live frames are submitted
    if len(vectors) >= 2 and not skip_liveness:
        yaw_span = max(yaws) - min(yaws)
        ear_span = max(ears) - min(ears)
        min_live = min(liveness_scores)
        if min_live < 0.52 and yaw_span < 0.03 and ear_span < 0.02:
            raise HTTPException(
                status_code=400,
                detail="Liveness check failed. Please capture front, slightly left, and slightly right live angles.",
            )

    # Mean normalized centroid + individual angle embeddings for robust matching
    centroid = np.mean(np.stack(vectors, axis=0), axis=0)
    norm = float(np.linalg.norm(centroid))
    if norm > 1e-12:
        centroid = centroid / norm

    dup_threshold = float(os.getenv("FACE_DUPLICATE_COSINE_THRESHOLD", "0.50"))
    company_profiles = _parse_company_profiles(existing_company_profiles)
    for other_id, other_vecs in company_profiles:
        if other_id == employee_id:
            continue
        for ov in other_vecs:
            if _cosine_similarity(centroid, ov) >= dup_threshold:
                raise HTTPException(
                    status_code=409,
                    detail="This face is already registered to another employee in your company.",
                )

    all_to_store = [
        [round(float(x), 6) for x in centroid.tolist()],
        *[[round(float(x), 6) for x in v.tolist()] for v in vectors],
    ]
    encrypted = encrypt_embeddings(all_to_store)
    _company_cache.pop(company_id, None)

    return {
        "ok": True,
        "embeddingVersion": EMBEDDING_VERSION,
        "sampleCount": len(vectors),
        "encryptedEmbeddings": encrypted,
        "livenessScore": round(min(liveness_scores) if liveness_scores else 1.0, 4),
        "avgBrightness": round(sum(brightness_vals) / len(brightness_vals), 2),
        "avgSharpness": round(sum(sharpness_vals) / len(sharpness_vals), 2),
        "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
    }


@app.post("/verify", dependencies=[Depends(verify_internal_secret)])
async def verify(
    image: UploadFile = File(...),
    company_id: str = Form(...),
    company_profiles: str = Form(default="[]"),
    challenge_frames: list[UploadFile] = File(default=[]),
    challenge_type: str = Form(default=""),
    target_employee_id: str = Form(default=""),
    cache_version: str = Form(default=""),
):
    t0 = time.perf_counter()
    engine = get_engine()
    raw = await image.read()
    try:
        bgr = engine.decode_image(raw)
    except ValueError as err:
        return {"matched": False, "code": "INVALID_IMAGE", "message": str(err)}

    res = engine.analyze(bgr, require_embedding=True, check_liveness=True, require_frontal=False)
    if not res.ok or not res.embedding:
        return {
            "matched": False,
            "code": res.code,
            "message": res.message,
            "faceCount": res.face_count,
            "livenessStatus": res.liveness_status,
            "livenessScore": res.liveness_score,
            "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
        }

    # If passive PAD is uncertain, require and validate active challenge frames (never trust frontend flags!)
    if res.liveness_status == "challenge":
        if not challenge_frames:
            return {
                "matched": False,
                "code": "CHALLENGE_REQUIRED",
                "message": "Checking liveness.",
                "livenessStatus": "challenge",
                "livenessScore": res.liveness_score,
                "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
            }
        ch_yaws = [res.yaw]
        ch_ears = [res.ear]
        primary_emb = np.asarray(res.embedding, dtype=np.float32)
        for cf in challenge_frames[:3]:
            c_raw = await cf.read()
            c_bgr = engine.decode_image(c_raw)
            c_res = engine.analyze(c_bgr, require_embedding=True, check_liveness=True)
            if not c_res.ok or not c_res.embedding:
                return {
                    "matched": False,
                    "code": c_res.code,
                    "message": c_res.message,
                    "livenessStatus": c_res.liveness_status,
                    "livenessScore": c_res.liveness_score,
                    "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
                }
            if _cosine_similarity(primary_emb, np.asarray(c_res.embedding, dtype=np.float32)) < 0.40:
                return {
                    "matched": False,
                    "code": "FAKE_FACE",
                    "message": "Fake face detected.",
                    "livenessStatus": "fake",
                    "livenessScore": min(res.liveness_score, c_res.liveness_score),
                    "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
                }
            ch_yaws.append(c_res.yaw)
            ch_ears.append(c_res.ear)

        yaw_delta = max(ch_yaws) - min(ch_yaws)
        ear_delta = max(ch_ears) - min(ch_ears)
        if challenge_type == "blink" and ear_delta < 0.035:
            return {
                "matched": False,
                "code": "FAKE_FACE",
                "message": "Fake face detected.",
                "livenessStatus": "fake",
                "livenessScore": res.liveness_score,
                "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
            }
        if challenge_type in ("turn_left", "turn_right", "head_turn") and yaw_delta < 0.07:
            return {
                "matched": False,
                "code": "FAKE_FACE",
                "message": "Fake face detected.",
                "livenessStatus": "fake",
                "livenessScore": res.liveness_score,
                "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
            }
        if yaw_delta < 0.05 and ear_delta < 0.035:
            return {
                "matched": False,
                "code": "FAKE_FACE",
                "message": "Fake face detected.",
                "livenessStatus": "fake",
                "livenessScore": res.liveness_score,
                "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
            }

    cache_key = f"{company_id}:{cache_version}"
    now = time.time()
    cached = _company_cache.get(cache_key)
    if cached and cached[0] > now and (not company_profiles or company_profiles == "[]"):
        emp_ids_flat, matrix = cached[1], cached[2]
    elif not company_profiles or company_profiles == "[]":
        if not target_employee_id:
            return {
                "matched": False,
                "code": "CACHE_MISS",
                "message": "Loading company face index.",
                "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
            }
        emp_ids_flat, matrix = [], np.empty((0, 128), dtype=np.float32)
    else:
        profiles = _parse_company_profiles(company_profiles)
        emp_ids_flat = []
        flat_vecs: list[np.ndarray] = []
        for emp_id, vecs in profiles:
            for v in vecs:
                emp_ids_flat.append(emp_id)
                flat_vecs.append(v)
        matrix = np.stack(flat_vecs, axis=0) if flat_vecs else np.empty((0, 128), dtype=np.float32)
        if not target_employee_id:
            _company_cache[cache_key] = (now + 300.0, emp_ids_flat, matrix)

    if target_employee_id and emp_ids_flat:
        keep = [i for i, eid in enumerate(emp_ids_flat) if eid == target_employee_id]
        emp_ids_flat = [emp_ids_flat[i] for i in keep]
        matrix = matrix[keep] if keep else np.empty((0, 128), dtype=np.float32)

    if len(emp_ids_flat) == 0:
        return {
            "matched": False,
            "code": "NOT_REGISTERED",
            "message": "Face not registered.",
            "livenessStatus": res.liveness_status,
            "livenessScore": res.liveness_score,
            "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
        }

    probe = np.asarray(res.embedding, dtype=np.float32)
    sims = matrix @ probe  # Vectorized O(N) dot product (<0.5ms for 500+ employees)
    per_emp_best: dict[str, float] = {}
    for idx, eid in enumerate(emp_ids_flat):
        s = float(sims[idx])
        prev = per_emp_best.get(eid)
        if prev is None or s > prev:
            per_emp_best[eid] = s

    ranked = sorted(per_emp_best.items(), key=lambda kv: kv[1], reverse=True)
    best_id, best_sim = ranked[0]
    second_sim = ranked[1][1] if len(ranked) > 1 else -1.0

    threshold = float(os.getenv("FACE_MATCH_COSINE_THRESHOLD", "0.38"))
    margin = float(os.getenv("FACE_AMBIGUITY_MARGIN", "0.025"))
    gap = best_sim - second_sim if second_sim >= 0 else 1.0

    if best_sim < threshold:
        return {
            "matched": False,
            "code": "NOT_REGISTERED",
            "message": "Face not registered.",
            "confidence": round(max(0.0, best_sim), 4),
            "livenessStatus": res.liveness_status,
            "livenessScore": res.liveness_score,
            "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
        }

    if second_sim >= 0 and gap < margin and best_sim < 0.50:
        return {
            "matched": False,
            "code": "AMBIGUOUS",
            "message": "Verifying identity.",
            "confidence": round(best_sim, 4),
            "livenessStatus": res.liveness_status,
            "livenessScore": res.liveness_score,
            "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
        }

    return {
        "matched": True,
        "code": "MATCHED",
        "message": "Attendance marked successfully.",
        "employeeId": best_id,
        "confidence": round(best_sim, 4),
        "livenessStatus": res.liveness_status,
        "livenessScore": res.liveness_score,
        "latencyMs": round((time.perf_counter() - t0) * 1000, 1),
    }
