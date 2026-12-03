import { BadRequestException, Injectable, type OnModuleDestroy, type OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface FaceAnalyzeResponse {
  ok: boolean;
  code: string;
  message: string;
  faceCount?: number;
  box?: { x: number; y: number; width: number; height: number } | null;
  brightness?: number;
  sharpness?: number;
  yaw?: number;
  ear?: number;
  livenessStatus?: 'live' | 'challenge' | 'fake' | 'unknown';
  livenessScore?: number;
  latencyMs?: number;
}

export interface FaceEnrollResponse {
  ok: boolean;
  embeddingVersion: string;
  sampleCount: number;
  encryptedEmbeddings: string;
  livenessScore: number;
  avgBrightness: number;
  avgSharpness: number;
  latencyMs: number;
}

export interface FaceVerifyResponse {
  matched: boolean;
  code: string;
  message: string;
  employeeId?: string;
  confidence?: number;
  faceCount?: number;
  livenessStatus?: 'live' | 'challenge' | 'fake' | 'unknown';
  livenessScore?: number;
  latencyMs?: number;
}

@Injectable()
export class FaceServiceClient implements OnModuleInit, OnModuleDestroy {
  private readonly rateHits = new Map<string, number[]>();
  private child: ChildProcess | null = null;
  private lastSpawnLog: string[] = [];
  private lastExitCode: number | null = null;

  async onModuleInit() {
    if (process.env.FACE_SERVICE_MANAGED === 'true') return;
    const url = this.getBaseUrl();
    if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(url)) return;
    if (await this.isHealthy()) return;

    const faceDir = existsSync(path.resolve(process.cwd(), 'face-service', 'app', 'main.py'))
      ? path.resolve(process.cwd(), 'face-service')
      : path.resolve(process.cwd(), '..', 'face-service');
    const candidates = [
      '/opt/face-venv/bin/uvicorn',
      path.join(faceDir, '.venv', 'Scripts', 'uvicorn.exe'),
      path.join(faceDir, '.venv', 'bin', 'uvicorn'),
    ];
    const uvicornBin = candidates.find((p) => existsSync(p));
    if (!uvicornBin || !existsSync(path.join(faceDir, 'app', 'main.py'))) {
      console.warn('[FaceServiceClient] Local Python face-service binary not found; skipping auto-spawn.');
      return;
    }

    const parsed = new URL(url);
    const port = parsed.port || '8001';
    console.log(`[FaceServiceClient] Auto-starting Python face-service on 127.0.0.1:${port}...`);
    this.child = spawn(uvicornBin, ['app.main:app', '--host', '127.0.0.1', '--port', port, '--workers', '1'], {
      cwd: faceDir,
      env: {
        ...process.env,
        FACE_SERVICE_SECRET: process.env.FACE_SERVICE_SECRET || 'hrms-face-internal-secret',
        FACE_ENCRYPTION_KEY: process.env.FACE_ENCRYPTION_KEY || 'hrms-face-biometric-encryption-key-2026',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const appendLog = (chunk: Buffer, stream: NodeJS.WriteStream) => {
      stream.write(chunk);
      const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
      this.lastSpawnLog.push(...lines);
      if (this.lastSpawnLog.length > 60) {
        this.lastSpawnLog = this.lastSpawnLog.slice(-60);
      }
    };
    this.child.stdout?.on('data', (d: Buffer) => appendLog(d, process.stdout));
    this.child.stderr?.on('data', (d: Buffer) => appendLog(d, process.stderr));
    this.child.on('exit', (code) => {
      this.lastExitCode = code;
      console.warn(`[FaceServiceClient] Python face-service exited with code ${code}`);
      this.child = null;
    });
  }

  onModuleDestroy() {
    if (this.child && !this.child.killed) {
      this.child.kill('SIGTERM');
      this.child = null;
    }
  }

  async getHealth(): Promise<{
    ok: boolean;
    url: string;
    detail?: unknown;
    error?: string;
    diagnostics?: Record<string, unknown>;
  }> {
    const url = this.getBaseUrl();
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2500) });
      const detail = await res.json().catch(() => ({}));
      return { ok: res.ok, url, detail };
    } catch (err: any) {
      let logTail = this.lastSpawnLog.slice(-30);
      if (existsSync('/tmp/face-service.log')) {
        try {
          const raw = readFileSync('/tmp/face-service.log', 'utf8');
          logTail = raw.split(/\r?\n/).filter(Boolean).slice(-30);
        } catch {
          // ignore
        }
      }
      return {
        ok: false,
        url,
        error: err?.message || 'Unreachable',
        diagnostics: {
          managed: process.env.FACE_SERVICE_MANAGED === 'true',
          uvicornExists: existsSync('/opt/face-venv/bin/uvicorn'),
          modelsExist: existsSync('/app/face-service/models/face_landmarker.task'),
          lastExitCode: this.lastExitCode,
          logTail,
        },
      };
    }
  }

  private async isHealthy(): Promise<boolean> {
    try {
      const res = await fetch(`${this.getBaseUrl()}/health`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch {
      return false;
    }
  }

  private getBaseUrl(): string {
    return (process.env.FACE_SERVICE_URL || 'http://127.0.0.1:8001').trim().replace(/\/+$/, '');
  }

  private getHeaders(): Record<string, string> {
    const secret = (process.env.FACE_SERVICE_SECRET || (this.child ? 'hrms-face-internal-secret' : '')).trim();
    return secret ? { 'X-Face-Service-Secret': secret } : {};
  }

  checkRateLimit(key: string, maxRequests: number, windowMs: number) {
    const now = Date.now();
    const list = (this.rateHits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= maxRequests) {
      throw new BadRequestException('Too many face scan attempts. Please wait a few seconds.');
    }
    list.push(now);
    this.rateHits.set(key, list);
  }

  private async postForm<T>(path: string, form: FormData, timeoutMs = 8000): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.getBaseUrl()}${path}`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: form,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let json: any = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = {};
      }
      if (!res.ok) {
        const detail = json?.detail || json?.message || `Face service error (${res.status})`;
        if (res.status >= 500) throw new ServiceUnavailableException(String(detail));
        throw new BadRequestException(String(detail));
      }
      return json as T;
    } catch (err: any) {
      if (err instanceof BadRequestException || err instanceof ServiceUnavailableException) {
        throw err;
      }
      console.error(`[FaceServiceClient] POST ${path} failed:`, err?.message || err);
      throw new ServiceUnavailableException('Face recognition service is temporarily unavailable. Attendance blocked.');
    } finally {
      clearTimeout(timer);
    }
  }

  async analyzeFrame(buffer: Buffer, checkLiveness = true): Promise<FaceAnalyzeResponse> {
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(buffer)], { type: 'image/jpeg' }), 'frame.jpg');
    form.append('check_liveness', String(checkLiveness));
    return this.postForm<FaceAnalyzeResponse>('/analyze-frame', form, 5000);
  }

  async enroll(params: {
    images: Array<{ buffer: Buffer; mimetype?: string }>;
    companyId: string;
    employeeId: string;
    existingCompanyProfiles: Array<{ employeeId: string; encryptedEmbeddings: string }>;
    skipLiveness?: boolean;
  }): Promise<FaceEnrollResponse> {
    const form = new FormData();
    params.images.forEach((img, idx) => {
      form.append(
        'images',
        new Blob([new Uint8Array(img.buffer)], { type: img.mimetype || 'image/jpeg' }),
        `sample-${idx}.jpg`,
      );
    });
    form.append('company_id', params.companyId);
    form.append('employee_id', params.employeeId);
    form.append('existing_company_profiles', JSON.stringify(params.existingCompanyProfiles));
    form.append('skip_liveness', String(Boolean(params.skipLiveness)));
    return this.postForm<FaceEnrollResponse>('/enroll', form, 12000);
  }

  async verify(params: {
    image: Buffer;
    companyId: string;
    companyProfiles: Array<{ employeeId: string; encryptedEmbeddings: string }>;
    challengeFrames?: Buffer[];
    challengeType?: string;
    targetEmployeeId?: string;
    cacheVersion?: string;
  }): Promise<FaceVerifyResponse> {
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(params.image)], { type: 'image/jpeg' }), 'probe.jpg');
    form.append('company_id', params.companyId);
    form.append('company_profiles', JSON.stringify(params.companyProfiles));
    if (params.challengeType) form.append('challenge_type', params.challengeType);
    if (params.targetEmployeeId) form.append('target_employee_id', params.targetEmployeeId);
    if (params.cacheVersion) form.append('cache_version', params.cacheVersion);
    for (const [idx, buf] of (params.challengeFrames || []).entries()) {
      form.append('challenge_frames', new Blob([new Uint8Array(buf)], { type: 'image/jpeg' }), `ch-${idx}.jpg`);
    }
    return this.postForm<FaceVerifyResponse>('/verify', form, 8000);
  }
}
