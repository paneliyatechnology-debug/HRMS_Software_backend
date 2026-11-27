export const ATTENDANCE_STATUSES = [
  'Present',
  'Absent',
  'Half Day',
  'Late',
  'Early Leave',
  'Leave',
  'Holiday',
  'Weekly Off',
  'Work From Home',
] as const;

export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export type WorkMode = 'Office' | 'Work From Home';

export type PunchType = 'IN' | 'OUT' | 'BREAK_START' | 'BREAK_END';

export const LOCKED_STATUSES: AttendanceStatus[] = ['Leave', 'Holiday', 'Weekly Off'];

export interface AttendanceRecord {
  id: string;
  companyId: string;
  companyName: string | null;
  userId: string;
  userName: string | null;
  workDate: string;
  status: AttendanceStatus;
  statusLocked: boolean;
  workMode: WorkMode;
  checkInAt: string | null;
  checkOutAt: string | null;
  totalMinutes: number;
  totalHours: string;
  lateMinutes: number;
  earlyMinutes: number;
  overtimeMinutes: number;
  missingPunch: boolean;
  note: string | null;
  punchCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AttendancePunch {
  id: string;
  attendanceId: string;
  type: PunchType;
  punchedAt: string;
  photoUrl: string | null;
}

export interface AttendanceAudit {
  id: string;
  attendanceId: string;
  actorId: string;
  actorName: string | null;
  action: 'update' | 'correction';
  reason: string | null;
  before: unknown;
  after: unknown;
  createdAt: string;
}

export interface AttendanceLogic {
  next: 'check-in' | 'check-out' | 'break-end' | 'blocked';
  shiftStart: string;
  shiftEnd: string;
  graceMinutes: number;
  weeklyOff: boolean;
  holiday: string | null;
  onLeave: boolean;
  totalMinutes: number;
  totalHours: string;
  lateMinutes: number;
  earlyMinutes: number;
  overtimeMinutes: number;
  breakMinutes: number;
  onBreak: boolean;
  missingPunch: boolean;
  status: AttendanceStatus | null;
  blocked: boolean;
  blockedReason: string | null;
  clockAction: 'in' | 'out' | null;
  breakAction: 'in' | 'out' | null;
}

export interface AttendanceSettings {
  companyId: string;
  shiftStart: string;
  shiftEnd: string;
  graceMinutes: number;
  weeklyOffs: number[];
  saturdayRule?: string;
  kioskVoiceLang?: string;
  kioskVoiceGender?: 'female' | 'male';
}

export interface HolidayRecord {
  id: string;
  companyId: string;
  date: string;
  name: string;
  createdAt: string;
}
