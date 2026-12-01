import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Response } from 'express';
import type { UserRole } from './user.model.js';

export const ACCESS_COOKIE = 'accessToken';
export const REFRESH_COOKIE = 'refreshToken';
export const ACCESS_SECONDS = 15 * 60;
export const REFRESH_SECONDS = 7 * 24 * 60 * 60;

export interface AccessPayload {
  sub: string;
  role: UserRole;
  type: 'access';
  exp: number;
}

export interface RefreshPayload {
  sub: string;
  jti: string;
  type: 'refresh';
  exp: number;
}

const secret = () => process.env.JWT_SECRET || 'hrms-dev-secret';

function b64(value: object) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function sign(payload: object) {
  const data = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}`;
  const signature = createHmac('sha256', secret()).update(data).digest('base64url');
  return `${data}.${signature}`;
}

function read<T extends { exp: number; type: string }>(token: string, type: T['type']): T | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const data = `${parts[0]}.${parts[1]}`;
  const expected = createHmac('sha256', secret()).update(data).digest('base64url');
  const actual = Buffer.from(parts[2]);
  const wanted = Buffer.from(expected);
  if (actual.length !== wanted.length || !timingSafeEqual(actual, wanted)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as T;
    if (payload.type !== type || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function signAccessToken(userId: string, role: UserRole) {
  const exp = Math.floor(Date.now() / 1000) + ACCESS_SECONDS;
  return sign({ sub: userId, role, type: 'access', exp });
}

export function signRefreshToken(userId: string, tokenId: string) {
  const exp = Math.floor(Date.now() / 1000) + REFRESH_SECONDS;
  return sign({ sub: userId, jti: tokenId, type: 'refresh', exp });
}

export function readAccessToken(token?: string) {
  if (!token) return null;
  return read<AccessPayload>(token, 'access');
}

export function readRefreshToken(token?: string) {
  if (!token) return null;
  return read<RefreshPayload>(token, 'refresh');
}

export function hashToken(token: string) {
  return scryptSync(token, 'hrms-refresh', 32).toString('hex');
}

export function newTokenId() {
  return randomBytes(16).toString('hex');
}

function cookieBase(res: Response) {
  const req = res.req;
  const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || '').toLowerCase();
  const isHttps = proto.includes('https') || Boolean(req?.secure) || process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    sameSite: (isHttps ? 'none' : 'lax') as 'none' | 'lax',
    secure: isHttps,
    path: '/',
  };
}

export function setAuthCookies(res: Response, accessToken: string, refreshToken?: string) {
  const base = cookieBase(res);
  res.cookie(ACCESS_COOKIE, accessToken, { ...base, maxAge: ACCESS_SECONDS * 1000 });
  if (refreshToken) {
    res.cookie(REFRESH_COOKIE, refreshToken, { ...base, maxAge: REFRESH_SECONDS * 1000 });
  }
}

export function clearAuthCookies(res: Response) {
  const base = cookieBase(res);
  res.clearCookie(ACCESS_COOKIE, base);
  res.clearCookie(REFRESH_COOKIE, base);
}
