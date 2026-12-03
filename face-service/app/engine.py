from __future__ import annotations

import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import mediapipe as mp
import numpy as np
import onnxruntime as ort
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision

MODELS_DIR = Path(__file__).resolve().parent.parent / "models"
LANDMARKER_PATH = MODELS_DIR / "face_landmarker.task"
SFACE_PATH = MODELS_DIR / "face_recognition_sface_2021dec.onnx"
MINIFASNET_PATH = MODELS_DIR / "minifasnet_v2.onnx"

ARCFACE_DST = np.array(
    [
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ],
    dtype=np.float32,
)

EMBEDDING_VERSION = "sface-2021dec-v1"


@dataclass
class FaceAnalysis:
    ok: bool
    code: str
    message: str
    face_count: int
    box: dict[str, int] | None = None
    brightness: float = 0.0
    sharpness: float = 0.0
    yaw: float = 0.0
    ear: float = 0.0
    liveness_status: str = "unknown"  # live | challenge | fake | unknown
    liveness_score: float = 0.0
    embedding: list[float] | None = None
    landmarks_5: list[list[float]] | None = None


def _l2_normalize(vec: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vec))
    if norm <= 1e-12:
        return vec
    return vec / norm


def _softmax(logits: np.ndarray) -> np.ndarray:
    shifted = logits - np.max(logits)
    exps = np.exp(shifted)
    return exps / (np.sum(exps) + 1e-12)


class FaceEngine:
    def __init__(self) -> None:
        t0 = time.perf_counter()
        if not LANDMARKER_PATH.exists():
            raise FileNotFoundError(f"Missing MediaPipe model: {LANDMARKER_PATH}")
        if not SFACE_PATH.exists():
            raise FileNotFoundError(f"Missing SFace model: {SFACE_PATH}")
        if not MINIFASNET_PATH.exists():
            raise FileNotFoundError(f"Missing MiniFASNetV2 model: {MINIFASNET_PATH}")

        base_options = mp_python.BaseOptions(model_asset_path=str(LANDMARKER_PATH))
        options = mp_vision.FaceLandmarkerOptions(
            base_options=base_options,
            running_mode=mp_vision.RunningMode.IMAGE,
            num_faces=5,
            min_face_detection_confidence=0.45,
            min_face_presence_confidence=0.45,
            min_tracking_confidence=0.45,
        )
        self.landmarker = mp_vision.FaceLandmarker.create_from_options(options)

        sess_opts = ort.SessionOptions()
        sess_opts.log_severity_level = 3
        sess_opts.intra_op_num_threads = 2
        sess_opts.inter_op_num_threads = 1

        self.sface_sess = ort.InferenceSession(
            str(SFACE_PATH), sess_options=sess_opts, providers=["CPUExecutionProvider"]
        )
        self.sface_input = self.sface_sess.get_inputs()[0].name

        self.pad_sess = ort.InferenceSession(
            str(MINIFASNET_PATH), sess_options=sess_opts, providers=["CPUExecutionProvider"]
        )
        self.pad_input = self.pad_sess.get_inputs()[0].name

        self.startup_ms = round((time.perf_counter() - t0) * 1000, 1)

    @staticmethod
    def decode_image(raw_bytes: bytes) -> np.ndarray:
        arr = np.frombuffer(raw_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None or img.size == 0:
            raise ValueError("Invalid or unreadable image.")
        h, w = img.shape[:2]
        if max(h, w) > 1280:
            scale = 1280.0 / max(h, w)
            img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
        return img

    @staticmethod
    def _eye_aspect_ratio(lms: Any, indices: tuple[int, int, int, int, int, int], w: int, h: int) -> float:
        pts = np.array([[lms[i].x * w, lms[i].y * h] for i in indices], dtype=np.float32)
        v1 = np.linalg.norm(pts[1] - pts[5])
        v2 = np.linalg.norm(pts[2] - pts[4])
        horiz = np.linalg.norm(pts[0] - pts[3]) + 1e-6
        return float((v1 + v2) / (2.0 * horiz))

    @staticmethod
    def _five_points(lms: Any, w: int, h: int) -> np.ndarray:
        le = np.array([(lms[33].x + lms[133].x) * 0.5 * w, (lms[33].y + lms[133].y) * 0.5 * h], dtype=np.float32)
        re = np.array([(lms[362].x + lms[263].x) * 0.5 * w, (lms[362].y + lms[263].y) * 0.5 * h], dtype=np.float32)
        nose = np.array([lms[1].x * w, lms[1].y * h], dtype=np.float32)
        lm = np.array([lms[61].x * w, lms[61].y * h], dtype=np.float32)
        rm = np.array([lms[291].x * w, lms[291].y * h], dtype=np.float32)
        return np.stack([le, re, nose, lm, rm], axis=0)

    def _run_pad(self, bgr: np.ndarray, box: dict[str, int]) -> tuple[float, bool]:
        h, w = bgr.shape[:2]
        bw, bh = box["width"], box["height"]
        cx = box["x"] + bw / 2.0
        cy = box["y"] + bh / 2.0
        scale = min(2.7, (h - 1) / max(bh, 1), (w - 1) / max(bw, 1))
        scale = max(scale, 1.0)
        new_w = bw * scale
        new_h = bh * scale
        x1 = int(max(0, round(cx - new_w / 2.0)))
        y1 = int(max(0, round(cy - new_h / 2.0)))
        x2 = int(min(w, round(cx + new_w / 2.0)))
        y2 = int(min(h, round(cy + new_h / 2.0)))
        crop = bgr[y1:y2, x1:x2]
        if crop.size == 0:
            return 0.0, True

        resized = cv2.resize(crop, (80, 80), interpolation=cv2.INTER_LINEAR)
        blob = resized.transpose(2, 0, 1)[None, ...].astype(np.float32)
        logits = self.pad_sess.run(None, {self.pad_input: blob})[0][0]
        probs = _softmax(logits)
        live_score = float(probs[1])

        # OpenCV passive screen-grid / moire heuristic on face crop
        fx1, fy1 = max(0, box["x"]), max(0, box["y"])
        fx2, fy2 = min(w, box["x"] + bw), min(h, box["y"] + bh)
        face_roi = bgr[fy1:fy2, fx1:fx2]
        moire_suspect = False
        if face_roi.size > 0 and min(face_roi.shape[:2]) >= 40:
            gray = cv2.cvtColor(face_roi, cv2.COLOR_BGR2GRAY).astype(np.float32)
            # High-frequency alternating pixel diff vs smooth diff (catches phone/monitor subpixel grids)
            hf = float(np.mean(np.abs(gray[:, 1:] - gray[:, :-1])))
            lf = float(np.mean(np.abs(gray[:, 4:] - gray[:, :-4])))
            if hf > 15.0 and hf > lf * 1.28:
                moire_suspect = True

        return live_score, moire_suspect

    def _extract_sface_embedding(self, bgr: np.ndarray, pts5: np.ndarray) -> list[float]:
        mat, _ = cv2.estimateAffinePartial2D(pts5, ARCFACE_DST, method=cv2.LMEDS)
        if mat is None:
            raise ValueError("Could not align face landmarks.")
        aligned = cv2.warpAffine(bgr, mat, (112, 112), borderValue=0)
        # SFace ONNX expects NCHW float32 BGR in [0, 255]
        blob = aligned.transpose(2, 0, 1)[None, ...].astype(np.float32)
        feat = self.sface_sess.run(None, {self.sface_input: blob})[0][0]
        normed = _l2_normalize(np.asarray(feat, dtype=np.float32))
        return [round(float(x), 6) for x in normed.tolist()]

    def analyze(
        self,
        bgr: np.ndarray,
        *,
        require_embedding: bool = True,
        check_liveness: bool = True,
        require_frontal: bool = False,
    ) -> FaceAnalysis:
        h, w = bgr.shape[:2]
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        res = self.landmarker.detect(mp_img)
        faces = res.face_landmarks or []

        if len(faces) == 0:
            return FaceAnalysis(
                ok=False,
                code="NO_FACE",
                message="Position your face inside the frame.",
                face_count=0,
            )
        if len(faces) > 1:
            return FaceAnalysis(
                ok=False,
                code="MULTIPLE_FACES",
                message="Multiple faces detected.",
                face_count=len(faces),
            )

        lms = faces[0]
        xs = [lm.x * w for lm in lms]
        ys = [lm.y * h for lm in lms]
        x1, y1 = max(0, int(min(xs))), max(0, int(min(ys)))
        x2, y2 = min(w, int(max(xs))), min(h, int(max(ys)))
        bw, bh = max(1, x2 - x1), max(1, y2 - y1)
        box = {"x": x1, "y": y1, "width": bw, "height": bh}

        if bw < max(56, int(w * 0.12)):
            return FaceAnalysis(
                ok=False,
                code="TOO_SMALL",
                message="Move closer to the camera.",
                face_count=1,
                box=box,
            )

        roi = bgr[y1:y2, x1:x2]
        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        brightness = float(np.mean(gray))
        sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())

        if brightness < 24.0:
            return FaceAnalysis(
                ok=False,
                code="LOW_LIGHT",
                message="Improve lighting.",
                face_count=1,
                box=box,
                brightness=round(brightness, 2),
                sharpness=round(sharpness, 2),
            )
        if brightness > 242.0:
            return FaceAnalysis(
                ok=False,
                code="OVEREXPOSED",
                message="Improve lighting.",
                face_count=1,
                box=box,
                brightness=round(brightness, 2),
                sharpness=round(sharpness, 2),
            )
        if sharpness < 18.0:
            return FaceAnalysis(
                ok=False,
                code="BLURRY",
                message="Hold steady. Image is too blurry.",
                face_count=1,
                box=box,
                brightness=round(brightness, 2),
                sharpness=round(sharpness, 2),
            )

        pts5 = self._five_points(lms, w, h)
        eye_mid_x = (pts5[0][0] + pts5[1][0]) * 0.5
        eye_dist = max(1.0, float(np.linalg.norm(pts5[1] - pts5[0])))
        yaw = float((pts5[2][0] - eye_mid_x) / eye_dist)

        left_ear = self._eye_aspect_ratio(lms, (33, 160, 158, 133, 153, 144), w, h)
        right_ear = self._eye_aspect_ratio(lms, (362, 385, 387, 263, 373, 380), w, h)
        ear = (left_ear + right_ear) * 0.5

        if require_frontal and abs(yaw) > 0.28:
            return FaceAnalysis(
                ok=False,
                code="NOT_FRONTAL",
                message="Look straight at the camera.",
                face_count=1,
                box=box,
                brightness=round(brightness, 2),
                sharpness=round(sharpness, 2),
                yaw=round(yaw, 4),
                ear=round(ear, 4),
            )

        liveness_status = "live"
        liveness_score = 1.0
        if check_liveness:
            live_threshold = float(os.getenv("FACE_PAD_LIVE_THRESHOLD", "0.78"))
            spoof_threshold = float(os.getenv("FACE_PAD_SPOOF_THRESHOLD", "0.30"))
            pad_score, moire_suspect = self._run_pad(bgr, box)
            liveness_score = round(pad_score, 4)

            if pad_score < spoof_threshold or (moire_suspect and pad_score < 0.75):
                return FaceAnalysis(
                    ok=False,
                    code="FAKE_FACE",
                    message="Fake face detected.",
                    face_count=1,
                    box=box,
                    brightness=round(brightness, 2),
                    sharpness=round(sharpness, 2),
                    yaw=round(yaw, 4),
                    ear=round(ear, 4),
                    liveness_status="fake",
                    liveness_score=liveness_score,
                )
            liveness_status = "live" if pad_score >= live_threshold else "challenge"

        embedding: list[float] | None = None
        if require_embedding:
            embedding = self._extract_sface_embedding(bgr, pts5)

        return FaceAnalysis(
            ok=True,
            code="OK",
            message="Face detected.",
            face_count=1,
            box=box,
            brightness=round(brightness, 2),
            sharpness=round(sharpness, 2),
            yaw=round(yaw, 4),
            ear=round(ear, 4),
            liveness_status=liveness_status,
            liveness_score=liveness_score,
            embedding=embedding,
            landmarks_5=pts5.tolist(),
        )
