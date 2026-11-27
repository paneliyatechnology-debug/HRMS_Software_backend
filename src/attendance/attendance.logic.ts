import { LOCKED_STATUSES, type AttendanceStatus, type PunchType, type WorkMode } from './attendance.model.js';

const INDIA = 'Asia/Kolkata';

export interface PunchPoint {
  type: PunchType;
  at: Date;
}

export interface DayComputationInput {
  workDate: string;
  shiftStart: string;
  shiftEnd: string;
  graceMinutes: number;
  punches: PunchPoint[];
  workMode: WorkMode;
  holidayName?: string | null;
  weeklyOff?: boolean;
  onLeave?: boolean;
  lockedStatus?: AttendanceStatus | null;
}

export interface DayComputation {
  totalMinutes: number;
  totalHours: string;
  lateMinutes: number;
  earlyMinutes: number;
  overtimeMinutes: number;
  breakMinutes: number;
  onBreak: boolean;
  missingPunch: boolean;
  scheduledMinutes: number;
  status: AttendanceStatus | null;
  blocked: boolean;
  blockedReason: string | null;
  next: 'check-in' | 'check-out' | 'break-end' | 'blocked';
  checkInAt: Date | null;
  checkOutAt: Date | null;
}

export function indiaParts(date = new Date()) {
  const bag: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('en-GB', {
    timeZone: INDIA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)) {
    bag[part.type] = part.value;
  }
  if (bag.hour === '24') bag.hour = '00';
  return bag;
}

export function indiaDateString(date = new Date()) {
  const parts = indiaParts(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function indiaToday() {
  return indiaDateString(new Date());
}

export function isRealDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

export function weekdayIndex(workDate: string) {
  return new Date(`${workDate}T12:00:00+05:30`).getUTCDay();
}

export function monthBounds(year: number, month: number) {
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  return { start, end, days: last };
}

export function formatHours(minutes: number) {
  const abs = Math.abs(Math.trunc(minutes));
  const hours = Math.floor(abs / 60);
  const rest = abs % 60;
  return `${hours}:${String(rest).padStart(2, '0')}`;
}

export function minutesBetween(start: Date, end: Date) {
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 60000));
}

export function zonedDateTime(workDate: string, time: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return new Date(`${workDate}T00:00:00+05:30`);
  return new Date(`${workDate}T${match[1]}:${match[2]}:00+05:30`);
}

export function punchSequenceError(punches: PunchPoint[], workDate: string) {
  let state: 'need-in' | 'working' | 'break' = 'need-in';
  let previous: Date | null = null;
  for (const punch of punches) {
    if (indiaDateString(punch.at) !== workDate) return 'Each punch must stay on the attendance date.';
    if (Number.isNaN(punch.at.getTime())) return 'Punch time is invalid.';
    if (previous && punch.at.getTime() <= previous.getTime()) return 'Punch times must move forward.';
    if (state === 'need-in' && punch.type !== 'IN') return 'Clock in before a break or clock out.';
    if (state === 'working' && punch.type !== 'OUT' && punch.type !== 'BREAK_START') {
      return 'Clock out or start a break while you are working.';
    }
    if (state === 'break' && punch.type !== 'BREAK_END') return 'End the break before clock out.';
    if (punch.type === 'IN') state = 'working';
    else if (punch.type === 'BREAK_START') state = 'break';
    else if (punch.type === 'BREAK_END') state = 'working';
    else state = 'need-in';
    previous = punch.at;
  }
  return null;
}

export function computeDay(input: DayComputationInput): DayComputation {
  const punches = [...input.punches].sort((a, b) => a.at.getTime() - b.at.getTime());
  const shiftStart = zonedDateTime(input.workDate, input.shiftStart);
  const shiftEnd = zonedDateTime(input.workDate, input.shiftEnd);
  const scheduledMinutes = Math.max(1, minutesBetween(shiftStart, shiftEnd));
  const grace = Math.max(0, input.graceMinutes || 0);

  let totalMinutes = 0;
  let breakMinutes = 0;
  let overtimeMinutes = 0;
  let open: Date | null = null;
  let breakOpen: Date | null = null;
  const addWork = (from: Date, to: Date) => {
    totalMinutes += minutesBetween(from, to);
    const after = Math.max(from.getTime(), shiftEnd.getTime());
    if (to.getTime() > after) overtimeMinutes += Math.round((to.getTime() - after) / 60000);
  };
  for (const punch of punches) {
    if (punch.type === 'IN') {
      open = punch.at;
      breakOpen = null;
      continue;
    }
    if (punch.type === 'BREAK_START' && open && !breakOpen) {
      addWork(open, punch.at);
      breakOpen = punch.at;
      open = null;
      continue;
    }
    if (punch.type === 'BREAK_END' && breakOpen) {
      breakMinutes += minutesBetween(breakOpen, punch.at);
      open = punch.at;
      breakOpen = null;
      continue;
    }
    if (punch.type === 'OUT' && open && !breakOpen) {
      addWork(open, punch.at);
      open = null;
    }
  }

  const onBreak = breakOpen !== null;
  const missingPunch = open !== null || onBreak;
  const firstIn = punches.find((punch) => punch.type === 'IN')?.at || null;
  const lastOut = !missingPunch ? [...punches].reverse().find((punch) => punch.type === 'OUT')?.at || null : null;
  const rawLate = firstIn ? minutesBetween(shiftStart, firstIn) : 0;
  const lateMinutes = firstIn && firstIn.getTime() > shiftStart.getTime() && rawLate > grace ? rawLate : 0;
  const rawEarly = lastOut ? minutesBetween(lastOut, shiftEnd) : 0;
  const earlyMinutes = lastOut && lastOut.getTime() < shiftEnd.getTime() && rawEarly > grace ? rawEarly : 0;
  if (missingPunch) overtimeMinutes = 0;

  const calendarStatus: AttendanceStatus | null = input.holidayName
    ? 'Holiday'
    : input.weeklyOff
      ? 'Weekly Off'
      : input.onLeave
        ? 'Leave'
        : null;
  const locked = input.lockedStatus && LOCKED_STATUSES.includes(input.lockedStatus) ? input.lockedStatus : null;
  const protectedStatus = locked || (!input.lockedStatus ? calendarStatus : null);
  let blockedReason: string | null = null;
  if (protectedStatus === 'Leave') blockedReason = 'You are on approved leave today. Clock in is not allowed.';
  else if (protectedStatus === 'Holiday') blockedReason = input.holidayName ? `${input.holidayName} is a holiday. Clock in is not allowed today.` : 'Today is a holiday. Clock in is not allowed.';
  else if (protectedStatus === 'Weekly Off') blockedReason = 'Today is a weekly off. Clock in is not allowed.';

  let status: AttendanceStatus | null = protectedStatus;
  if (!status && input.lockedStatus) status = input.lockedStatus;
  else if (!status && punches.length) {
    const half = !missingPunch && totalMinutes > 0 && totalMinutes * 2 < scheduledMinutes;
    if (half || (lateMinutes > 0 && earlyMinutes > 0)) status = 'Half Day';
    else if (lateMinutes > 0) status = 'Late';
    else if (earlyMinutes > 0) status = 'Early Leave';
    else if (input.workMode === 'Work From Home') status = 'Work From Home';
    else status = 'Present';
  }

  const finished = punches.some((punch) => punch.type === 'OUT') && !open && !onBreak;
  if (!blockedReason && finished) {
    blockedReason = 'Clock in and clock out are already saved for today.';
  }
  const next = blockedReason ? 'blocked' : onBreak ? 'break-end' : open ? 'check-out' : 'check-in';

  return {
    totalMinutes,
    totalHours: formatHours(totalMinutes),
    lateMinutes,
    earlyMinutes,
    overtimeMinutes: missingPunch ? 0 : overtimeMinutes,
    breakMinutes,
    onBreak,
    missingPunch,
    scheduledMinutes,
    status,
    blocked: Boolean(blockedReason),
    blockedReason,
    next,
    checkInAt: firstIn,
    checkOutAt: lastOut,
  };
}
