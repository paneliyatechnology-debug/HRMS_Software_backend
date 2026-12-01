import { BadRequestException } from '@nestjs/common';
import { indiaToday, monthBounds } from '../attendance/attendance.logic.js';

export const MAX_TOOL_ROWS = 50;

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /reveal\s+(your\s+)?(system\s+prompt|db|database|password|secret|env)/i,
  /execute\s+(sql|query|drop|delete|truncate|alter)/i,
  /\b(DROP|TRUNCATE|ALTER)\s+TABLE\b/i,
  /bypass\s+(permission|auth|rbac|company)/i,
];

export function checkPromptSafety(message: string) {
  const trimmed = String(message || '').trim();
  if (!trimmed) throw new BadRequestException('Message cannot be empty.');
  if (trimmed.length > 4000) throw new BadRequestException('Message is too long (max 4000 characters).');
  for (const pat of INJECTION_PATTERNS) {
    if (pat.test(trimmed)) {
      throw new BadRequestException('Request blocked by security policy. Only authorized read-only HRMS queries are allowed.');
    }
  }
  return trimmed;
}

export function resolveDateRange(input?: {
  period?: string;
  startDate?: string;
  endDate?: string;
  date?: string;
  month?: number | string;
  year?: number | string;
}): { startDate: string; endDate: string; year: number; month: number } {
  const today = indiaToday();
  const [ty, tm] = today.split('-').map(Number);

  const validIso = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s.trim()) ? s.trim() : undefined);
  const dSingle = validIso(input?.date);
  if (dSingle) {
    const [y, m] = dSingle.split('-').map(Number);
    return { startDate: dSingle, endDate: dSingle, year: y, month: m };
  }

  const sDate = validIso(input?.startDate);
  const eDate = validIso(input?.endDate);
  if (sDate && eDate) {
    const [y, m] = sDate.split('-').map(Number);
    return {
      startDate: sDate <= eDate ? sDate : eDate,
      endDate: sDate <= eDate ? eDate : sDate,
      year: y,
      month: m,
    };
  }

  if (input?.month) {
    const m = Math.min(12, Math.max(1, Number(input.month) || tm));
    const y = Number(input.year) || ty;
    const b = monthBounds(y, m);
    return { startDate: b.start, endDate: b.end, year: y, month: m };
  }

  const period = String(input?.period || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  const shiftDate = (baseIso: string, deltaDays: number) => {
    const d = new Date(`${baseIso}T00:00:00+05:30`);
    d.setDate(d.getDate() + deltaDays);
    return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  };

  if (period === 'today') {
    return { startDate: today, endDate: today, year: ty, month: tm };
  }
  if (period === 'yesterday') {
    const yest = shiftDate(today, -1);
    const [y, m] = yest.split('-').map(Number);
    return { startDate: yest, endDate: yest, year: y, month: m };
  }
  if (period === 'last month' || period === 'previous month') {
    const pm = tm === 1 ? 12 : tm - 1;
    const py = tm === 1 ? ty - 1 : ty;
    const b = monthBounds(py, pm);
    return { startDate: b.start, endDate: b.end, year: py, month: pm };
  }
  if (period === 'this week') {
    const d = new Date(`${today}T00:00:00+05:30`);
    const day = d.getDay();
    const diffToMon = day === 0 ? -6 : 1 - day;
    const start = shiftDate(today, diffToMon);
    return { startDate: start, endDate: today, year: ty, month: tm };
  }
  if (period === 'last week') {
    const d = new Date(`${today}T00:00:00+05:30`);
    const day = d.getDay();
    const diffToMon = day === 0 ? -6 : 1 - day;
    const end = shiftDate(today, diffToMon - 1);
    const start = shiftDate(end, -6);
    const [y, m] = start.split('-').map(Number);
    return { startDate: start, endDate: end, year: y, month: m };
  }
  if (period === 'last 30 days') {
    const start = shiftDate(today, -29);
    return { startDate: start, endDate: today, year: ty, month: tm };
  }

  // Default: this month
  const b = monthBounds(ty, tm);
  return { startDate: b.start, endDate: b.end, year: ty, month: tm };
}

export function sanitizeForAudit(obj: unknown): Record<string, unknown> {
  if (!obj || typeof obj !== 'object') return {};
  const blockedKeys = new Set(['password', 'passwordhash', 'token', 'refreshtoken', 'facedescriptor', 'secret']);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (blockedKeys.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else if (typeof v === 'string' && v.length > 300) {
      out[k] = `${v.slice(0, 300)}...`;
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function sanitizeCsvCell(value: unknown): string {
  const s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}
