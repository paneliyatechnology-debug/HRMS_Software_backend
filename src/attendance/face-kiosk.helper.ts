import { BadRequestException } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const FACE_MATCH_THRESHOLD = 0.35;
export const FACE_RELAXED_THRESHOLD = 0.38;
export const FACE_AMBIGUITY_MARGIN = 0.03;
export const FACE_RELAXED_MARGIN = 0.06;

const KIOSK_SESSION_SECRET =
  process.env.KIOSK_SESSION_SECRET ||
  process.env.JWT_SECRET ||
  randomBytes(32).toString('hex');

const seenNonces = new Map<string, number>();
const employeeLocks = new Map<string, Promise<unknown>>();

export function issueKioskSessionToken(companyId: string, actorId: string): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const nonce = randomBytes(8).toString('hex');
  const payload = Buffer.from(JSON.stringify({ companyId, actorId, expiresAt, nonce })).toString('base64url');
  const sig = createHmac('sha256', KIOSK_SESSION_SECRET).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expiresAt };
}

export function verifyKioskSessionToken(token: unknown, companyId: string, actorId: string): boolean {
  if (typeof token !== 'string' || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = createHmac('sha256', KIOSK_SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      companyId?: string;
      actorId?: string;
      expiresAt?: number;
    };
    if (!data || data.companyId !== companyId || data.actorId !== actorId) return false;
    return typeof data.expiresAt === 'number' && data.expiresAt > Date.now();
  } catch {
    return false;
  }
}

function unitVector(values: number[]): number[] {
  let sum = 0;
  for (const v of values) sum += v * v;
  const norm = Math.sqrt(sum) || 1;
  return values.map((v) => v / norm);
}

export function normalizedFaceDistance(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return Number.POSITIVE_INFINITY;
  const ua = unitVector(a);
  const ub = unitVector(b);
  let sum = 0;
  for (let i = 0; i < ua.length; i += 1) {
    const d = ua[i] - ub[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

export function matchBestEmployee<
  T extends { id: string; face: number[]; faces?: number[][] },
>(profiles: T[], liveFace: number[]): T {
  let best: { person: T; distance: number } | null = null;
  let second: { person: T; distance: number } | null = null;

  for (const person of profiles) {
    const candidates = person.faces?.length ? person.faces : [person.face];
    let minD = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
      const d = normalizedFaceDistance(candidate, liveFace);
      if (d < minD) minD = d;
    }
    if (!Number.isFinite(minD)) continue;
    if (!best || minD < best.distance) {
      second = best;
      best = { person, distance: minD };
    } else if (!second || minD < second.distance) {
      second = { person, distance: minD };
    }
  }

  if (!best) {
    throw new BadRequestException('This face is not the same as one profile photo.');
  }

  const gap = second ? second.distance - best.distance : Number.POSITIVE_INFINITY;
  console.log(
    `[FaceKiosk] best=${best.person.id} d1=${best.distance.toFixed(3)} second=${second ? second.person.id : 'none'} d2=${second ? second.distance.toFixed(3) : 'inf'} gap=${gap.toFixed(3)}`,
  );
  if (best.distance <= 0.28) {
    if (second && gap < 0.015) {
      throw new BadRequestException('Face match is ambiguous. Look directly at the camera and try again.');
    }
    return best.person;
  }
  if (best.distance <= FACE_MATCH_THRESHOLD) {
    if (second && gap < FACE_AMBIGUITY_MARGIN) {
      throw new BadRequestException('Face match is ambiguous. Look directly at the camera and try again.');
    }
    return best.person;
  }

  if (best.distance <= FACE_RELAXED_THRESHOLD && gap >= FACE_RELAXED_MARGIN) {
    return best.person;
  }

  throw new BadRequestException('This face is not the same as one profile photo.');
}

export function claimScanNonce(nonce?: string | null): boolean {
  const clean = String(nonce || '').trim();
  if (!clean) return true;
  const now = Date.now();
  for (const [k, exp] of seenNonces.entries()) {
    if (exp <= now) seenNonces.delete(k);
  }
  if (seenNonces.has(clean)) return false;
  seenNonces.set(clean, now + 15000);
  return true;
}

export async function withEmployeePunchLock<R>(
  companyId: string,
  employeeId: string,
  fn: () => Promise<R>,
): Promise<R> {
  const key = `${companyId}:${employeeId}`;
  const prev = employeeLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  employeeLocks.set(key, prev.then(() => current));
  try {
    await prev;
    return await fn();
  } finally {
    release();
    if (employeeLocks.get(key) === current) {
      employeeLocks.delete(key);
    }
  }
}
