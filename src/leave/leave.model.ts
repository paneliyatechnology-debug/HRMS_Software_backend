export const LEAVE_STATUSES = ['Pending', 'Approved', 'Rejected', 'Cancelled'] as const;
export const LEAVE_PORTIONS = ['First Half', 'Full Day', 'Second Half'] as const;

export type LeaveStatus = (typeof LEAVE_STATUSES)[number];
export type LeaveType = string;
export type LeavePortion = (typeof LEAVE_PORTIONS)[number];

export interface LeaveTypeRecord {
  id: string;
  companyId: string;
  name: string;
  daysPerYear: number | null;
  usedDays: number;
  remainingDays: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeaveDay {
  date: string;
  portion: LeavePortion;
}

export interface LeaveRecord {
  id: string;
  companyId: string;
  companyName: string | null;
  userId: string;
  userName: string | null;
  appliedBy: string;
  appliedByName: string | null;
  leaveType: LeaveType | null;
  startDate: string;
  endDate: string;
  days: LeaveDay[];
  totalDays: number;
  reason: string | null;
  status: LeaveStatus;
  response: string | null;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeaveWriteInput {
  companyId: string;
  userId: string;
  appliedBy: string;
  leaveType: LeaveType;
  days: LeaveDay[];
  reason?: string | null;
}

export function eachLeaveDate(start: string, end: string) {
  const dates: string[] = [];
  const cursor = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cursor.getTime() <= last.getTime() && dates.length < 32) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

export function leaveDayValue(portion: LeavePortion) {
  return portion === 'Full Day' ? 1 : 0.5;
}
