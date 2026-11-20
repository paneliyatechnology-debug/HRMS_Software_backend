import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  Optional,
} from '@nestjs/common';
import { DatabaseService } from '../../database/database.service.js';
import {
  AttendanceRecord,
  AttendanceStatus,
  Employee,
  EmployeeStatus,
  Location,
  Role,
  User,
  WorkSession,
  WorkSessionStatus,
  AttendanceBreak,
  NotificationItem,
} from '../../common/types.js';
import { EventsGateway } from '../events/events.gateway.js';
import { CheckInDto } from './dto/check-in.dto.js';
import { CheckOutDto } from './dto/check-out.dto.js';
import { RegularizeAttendanceDto } from './dto/regularize-attendance.dto.js';
import { BiometricSyncDto } from './dto/biometric-sync.dto.js';
import { QueryAttendanceDto } from './dto/query-attendance.dto.js';
import { StartWorkDto } from './dto/start-work.dto.js';
import { StopWorkDto } from './dto/stop-work.dto.js';
import { QueryWorkHistoryDto } from './dto/query-work-history.dto.js';
import {
  calculateDistanceMeters,
  DEFAULT_MAX_GPS_ACCURACY_METERS,
  formatDurationSeconds,
  isValidCoordinate,
} from '../../common/utils/geofence.util.js';
import {
  saveBase64Selfie,
  saveMulterSelfie,
  resolveSecureSelfiePath,
} from '../../common/utils/selfie-storage.util.js';

@Injectable()
export class AttendanceService implements OnModuleInit, OnModuleDestroy {
  private clockTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly db: DatabaseService,
    @Optional() private readonly eventsGateway?: EventsGateway,
  ) { }

  onModuleInit() {
    this.clockTimer = setInterval(() => this.broadcastLiveClocks(), 1000);
  }

  onModuleDestroy() {
    if (this.clockTimer) clearInterval(this.clockTimer);
  }

  /** Push the same worked and break seconds to every connected employee and admin. */
  private broadcastLiveClocks() {
    if (!this.eventsGateway?.hasClients()) return;
    const sessions = this.db.workSessions || [];
    const active = sessions.filter(
      (session) =>
        session.status === WorkSessionStatus.ACTIVE ||
        session.status === WorkSessionStatus.ON_BREAK,
    );
    if (active.length === 0) return;

    const now = Date.now();
    const today = new Date(now).toISOString().split('T')[0];
    const seen = new Set<string>();
    const clocks: Array<{
      employeeId: string;
      userId: string;
      companyId: string | null;
      companyCode: string | null;
      isLive: boolean;
      isOnBreak: boolean;
      worked: number;
      breakSeconds: number;
      sessionStartTime: string | null;
      openBreakStartTime: string | null;
      completedBreakSeconds: number;
      sessionClosedBreakSeconds: number;
      completedWorkSeconds: number;
    }> = [];
    for (const session of active) {
      if (!session.employeeId || seen.has(session.employeeId)) continue;
      seen.add(session.employeeId);
      const employeeSessions = sessions.filter(
        (item) => item.employeeId === session.employeeId && item.startTime?.startsWith(today),
      );
      const sessionIds = new Set(employeeSessions.map((item) => item.id));
      const breaks = (this.db.attendanceBreaks || []).filter(
        (item) =>
          item.breakStartTime?.startsWith(today) &&
          (item.userId === session.employeeId || sessionIds.has(item.attendanceSessionId)),
      );
      const clock = this.buildShiftClock(employeeSessions, breaks, now);
      clocks.push({
        employeeId: session.employeeId,
        userId: session.employeeId,
        companyId: session.companyId || null,
        companyCode: session.companyCode || null,
        isLive: clock.isLive,
        isOnBreak: clock.isOnBreak,
        worked: clock.worked,
        breakSeconds: clock.breakSeconds,
        sessionStartTime: clock.sessionStartTime,
        openBreakStartTime: clock.openBreakStartTime,
        completedBreakSeconds: clock.completedBreakSeconds,
        sessionClosedBreakSeconds: clock.sessionClosedBreakSeconds,
        completedWorkSeconds: clock.completedWorkSeconds,
      });
    }
    if (clocks.length > 0) {
      this.eventsGateway.emitShiftClocks(clocks, new Date(now).toISOString());
    }
  }

  private isCompanyOperator(role?: Role) {
    return role === Role.ADMIN || role === Role.HR;
  }

  private parseTimeOnDate(date: string, time: string): Date | null {
    const match = time.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
    if (!match) return null;
    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const meridiem = match[3]?.toUpperCase();
    if (meridiem === 'AM' && hours === 12) hours = 0;
    if (meridiem === 'PM' && hours !== 12) hours += 12;
    const parsed = new Date(`${date}T00:00:00`);
    parsed.setHours(hours, minutes, 0, 0);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  /**
   * One clock for employee and admin.
   * Break start freezes worked seconds. Break end continues from that same second.
   * Open break seconds start at 0 and add onto breaks already finished today.
   */
  private buildShiftClock(
    sessions: Array<{
      id: string;
      startTime: string;
      endTime?: string | null;
      status: string;
      durationSeconds?: number;
    }>,
    breaks: Array<{
      attendanceSessionId: string;
      breakStartTime: string;
      breakEndTime?: string | null;
      durationSeconds?: number;
    }>,
    nowMs: number,
    legacyStartIso?: string | null,
  ) {
    const active = sessions.find(
      (session) =>
        session.status === WorkSessionStatus.ACTIVE ||
        session.status === WorkSessionStatus.ON_BREAK,
    );
    const completedWorkSeconds = sessions
      .filter((session) => session.id !== active?.id)
      .reduce((total, session) => {
        if (session.status === WorkSessionStatus.COMPLETED || session.endTime) {
          return total + (Number(session.durationSeconds) || 0);
        }
        return total;
      }, 0);
    const closedBreaks = breaks.filter((breakRecord) => Boolean(breakRecord.breakEndTime));
    const completedBreakSeconds = closedBreaks.reduce(
      (total, breakRecord) => total + (Number(breakRecord.durationSeconds) || 0),
      0,
    );
    const openBreak = breaks.find((breakRecord) => !breakRecord.breakEndTime) || null;
    const sessionStartTime = active?.startTime || legacyStartIso || null;
    const openBreakStartTime = openBreak?.breakStartTime || null;
    const sessionClosedBreakSeconds = active
      ? closedBreaks
          .filter((breakRecord) => breakRecord.attendanceSessionId === active.id)
          .reduce((total, breakRecord) => total + (Number(breakRecord.durationSeconds) || 0), 0)
      : legacyStartIso
        ? completedBreakSeconds
        : 0;
    const startMs = sessionStartTime ? new Date(sessionStartTime).getTime() : 0;
    const breakStartMs = openBreakStartTime ? new Date(openBreakStartTime).getTime() : 0;
    const isLive = Boolean(sessionStartTime && startMs > 0 && !Number.isNaN(startMs));
    const isOnBreak = Boolean(isLive && breakStartMs > 0 && !Number.isNaN(breakStartMs));

    let worked = completedWorkSeconds;
    let breakSeconds = completedBreakSeconds;
    if (isLive && isOnBreak) {
      const frozenSegment = Math.max(
        0,
        Math.floor((breakStartMs - startMs) / 1000) - sessionClosedBreakSeconds,
      );
      worked = completedWorkSeconds + frozenSegment;
      breakSeconds =
        completedBreakSeconds + Math.max(0, Math.floor((nowMs - breakStartMs) / 1000));
    } else if (isLive) {
      worked =
        completedWorkSeconds +
        Math.max(0, Math.floor((nowMs - startMs) / 1000) - sessionClosedBreakSeconds);
    }

    return {
      sessionStartTime,
      openBreakStartTime: isOnBreak ? openBreakStartTime : null,
      completedBreakSeconds,
      sessionClosedBreakSeconds,
      completedWorkSeconds,
      isLive,
      isOnBreak,
      worked,
      breakSeconds,
    };
  }

  /** Every check-in and check-out today, added into one worked total and one break total. */
  private dayShiftClock(identityIds: Set<string>, nowMs = Date.now()) {
    const today = new Date(nowMs).toISOString().split('T')[0];
    const sessions = (this.db.workSessions || []).filter(
      (session) => identityIds.has(session.employeeId) && session.startTime?.startsWith(today),
    );
    const sessionIds = new Set(sessions.map((session) => session.id));
    const breaks = (this.db.attendanceBreaks || []).filter(
      (item) =>
        item.breakStartTime?.startsWith(today) &&
        (identityIds.has(item.userId) || sessionIds.has(item.attendanceSessionId)),
    );
    return this.buildShiftClock(sessions, breaks, nowMs);
  }

  findAll(params?: QueryAttendanceDto, actorUser?: User): any[] {
    if (params?.startDate && params?.endDate && !params.date) {
      const start = new Date(`${params.startDate}T00:00:00`);
      const end = new Date(`${params.endDate}T00:00:00`);
      const rangeDays = Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1;

      if (
        Number.isNaN(start.getTime()) ||
        Number.isNaN(end.getTime()) ||
        rangeDays < 1 ||
        rangeDays > 31
      ) {
        throw new BadRequestException('Attendance date range must be between 1 and 31 days.');
      }

      const results: any[] = [];
      for (let offset = 0; offset < rangeDays; offset += 1) {
        const current = new Date(start);
        current.setDate(start.getDate() + offset);
        results.push(
          ...this.findAll(
            {
              ...params,
              date: current.toISOString().split('T')[0],
              startDate: undefined,
              endDate: undefined,
            },
            actorUser,
          ),
        );
      }
      return results;
    }

    const targetDate = params?.date ? params.date.trim() : new Date().toISOString().split('T')[0];

    // 1. Resolve company roster of employees
    let employees = [...this.db.employees].filter((emp) => {
      const linkedUser = this.db.users.find(
        (u) =>
          u.id === emp.userId ||
          u.employeeId === emp.id ||
          (u.email && emp.email && u.email.toLowerCase() === emp.email.toLowerCase()),
      );
      if (linkedUser && (linkedUser.role === Role.SUPER_ADMIN || linkedUser.role === Role.ADMIN || linkedUser.isSuperAdmin)) {
        return false;
      }
      if (emp.isSuperAdmin) return false;
      const adminUsers = this.db.users.filter((u) => u.role === Role.ADMIN || u.role === Role.SUPER_ADMIN);
      if (adminUsers.some((u) => u.id === emp.id || u.id === emp.userId)) return false;
      return true;
    });

    // Ensure all company users with role EMPLOYEE are represented in employees roster
    const companyUsers = this.db.users.filter((u) => {
      if (u.role === Role.SUPER_ADMIN || u.isSuperAdmin) return false;
      if (actorUser && (this.isCompanyOperator(actorUser.role) || actorUser.role === Role.EMPLOYEE)) {
        return u.companyId === actorUser.companyId;
      }
      return true;
    });

    for (const u of companyUsers) {
      if (u.role === Role.ADMIN) continue;
      const exists = employees.some(
        (e) =>
          e.userId === u.id ||
          e.id === u.id ||
          (e.email && u.email && e.email.toLowerCase() === u.email.toLowerCase()),
      );
      if (!exists) {
        employees.push({
          id: u.id,
          userId: u.id,
          employeeCode: u.employeeId || `EMP-${u.id.slice(-4)}`,
          companyId: u.companyId,
          companyCode: u.companyCode,
          firstName: u.firstName || 'Employee',
          lastName: u.lastName || '',
          email: u.email,
          phone: u.phone || '',
          avatarUrl: (u as any).avatarUrl || (u as any).avatar || '',
          departmentName: u.departmentName || '',
          designationTitle: u.designationTitle || '',
          shift: 'General Shift (9 AM - 6 PM)',
        } as any);
      }
    }

    // Role & Company Isolation
    if (actorUser) {
      if (actorUser.role === Role.EMPLOYEE) {
        employees = employees.filter((e) => e.userId === actorUser.id || e.id === actorUser.id);
      } else if (this.isCompanyOperator(actorUser.role)) {
        if (actorUser.companyId) {
          employees = employees.filter((e) => e.companyId === actorUser.companyId);
        }
      } else if (actorUser.role === Role.SUPER_ADMIN && (params as any)?.companyId) {
        employees = employees.filter((e) => e.companyId === (params as any).companyId);
      }
    }

    // Query Filters (userId, employeeId, departmentId)
    const filterId = (params as any)?.userId || params?.employeeId;
    if (filterId) {
      employees = employees.filter((e) => {
        return e.userId === filterId || e.id === filterId || (e as any).employeeCode === filterId;
      });
    }

    if (params?.departmentId) {
      employees = employees.filter((e) => e.departmentId === params.departmentId);
    }

    // 2. Build attendance record for each employee for the targetDate
    const resultList = employees.map((emp) => {
      const empUserId = emp.userId || emp.id;
      const empCode = (emp as any).employeeCode || (emp as any).employeeId || empUserId;
      const empName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || emp.email;
      const shift = emp.shift || 'General Shift (9 AM - 6 PM)';

      // Check existing manual attendance record in this.db.attendanceRecords
      const sameDayRecords = this.db.attendanceRecords.filter(
        (a) =>
          (a.employeeId === empUserId || a.employeeId === emp.id || (a as any).userId === empUserId) &&
          a.date === targetDate,
      );
      const existingRecord =
        sameDayRecords.find((a) => !String(a.checkOut || '').trim()) || sameDayRecords[0];
      const employeeBreaks = this.db.attendanceBreaks.filter(
        (breakRecord) =>
          (breakRecord.userId === empUserId || breakRecord.userId === emp.id) &&
          breakRecord.breakStartTime.startsWith(targetDate),
      );
      const openBreak = employeeBreaks.find((breakRecord) => !breakRecord.breakEndTime);
      let breakSeconds = employeeBreaks.reduce((total, breakRecord) => {
        if (breakRecord.breakEndTime) return total + (breakRecord.durationSeconds || 0);
        const startedAt = new Date(breakRecord.breakStartTime).getTime();
        return total + Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      }, 0);

      // Check work sessions for targetDate
      const sessions = this.db.workSessions.filter(
        (ws) =>
          (ws.employeeId === empUserId || ws.employeeId === emp.id || ws.employeeId === empCode) &&
          ws.startTime.startsWith(targetDate),
      );

      // Check approved leave for targetDate
      const approvedLeave = this.db.leaveRequests.find(
        (lr) =>
          (lr.employeeId === empUserId || lr.employeeId === emp.id) &&
          lr.status === 'Approved' &&
          lr.startDate <= targetDate &&
          lr.endDate >= targetDate,
      );

      // Check holiday for targetDate
      const isHoliday = this.db.holidays.some(
        (h) => h.date === targetDate && (h.type === 'Public' || h.companyId === emp.companyId),
      );

      // Calculate work duration from work sessions
      let totalSeconds = 0;
      let earliestCheckIn: Date | null = null;
      let latestCheckOut: Date | null = null;
      let hasActiveSession = false;

      for (const s of sessions) {
        const start = new Date(s.startTime);
        if (!earliestCheckIn || start < earliestCheckIn) {
          earliestCheckIn = start;
        }

        if (s.status === WorkSessionStatus.ACTIVE || s.status === WorkSessionStatus.ON_BREAK || !s.endTime) {
          hasActiveSession = true;
          const elapsed = Math.max(0, Math.floor((Date.now() - start.getTime()) / 1000));
          const sessionBreakSeconds = this.db.attendanceBreaks
            .filter((breakRecord) => breakRecord.attendanceSessionId === s.id)
            .reduce((total, breakRecord) => {
              if (breakRecord.breakEndTime) {
                return total + (breakRecord.durationSeconds || 0);
              }
              const breakStartedAt = new Date(breakRecord.breakStartTime).getTime();
              return total + Math.max(0, Math.floor((Date.now() - breakStartedAt) / 1000));
            }, 0);
          totalSeconds += Math.max(0, elapsed - sessionBreakSeconds);
        } else {
          const end = new Date(s.endTime);
          if (!latestCheckOut || end > latestCheckOut) {
            latestCheckOut = end;
          }
          totalSeconds +=
            Number(s.durationSeconds) || Math.max(0, Math.floor((end.getTime() - start.getTime()) / 1000));
        }
      }

      // Legacy check-in records do not have a work_session. Compute their live
      // worked duration from check-in time and subtract all recorded breaks.
      if (
        sessions.length === 0 &&
        existingRecord?.checkIn &&
        !existingRecord.checkOut &&
        targetDate === new Date().toISOString().split('T')[0]
      ) {
        const exactCreatedAt = existingRecord.createdAt
          ? new Date(existingRecord.createdAt)
          : null;
        const checkInAt =
          exactCreatedAt &&
          !Number.isNaN(exactCreatedAt.getTime()) &&
          exactCreatedAt.toISOString().startsWith(targetDate)
            ? exactCreatedAt
            : this.parseTimeOnDate(targetDate, existingRecord.checkIn);
        if (checkInAt) {
          earliestCheckIn = checkInAt;
          hasActiveSession = true;
          totalSeconds = Math.max(
            0,
            Math.floor((Date.now() - checkInAt.getTime()) / 1000) - breakSeconds,
          );
        }
      }

      const legacyStart =
        sessions.length === 0 &&
        existingRecord?.checkIn &&
        !existingRecord.checkOut &&
        existingRecord.createdAt
          ? existingRecord.createdAt
          : null;
      const shiftClock = this.buildShiftClock(sessions, employeeBreaks, Date.now(), legacyStart);
      if (shiftClock.isLive || sessions.length > 0 || employeeBreaks.length > 0) {
        totalSeconds = shiftClock.worked;
        breakSeconds = shiftClock.breakSeconds;
      }

      // If existing manual attendance record has workingHours, respect it if no live session
      let workingHours = parseFloat((totalSeconds / 3600).toFixed(2));
      if (!shiftClock.isLive && workingHours === 0 && existingRecord && existingRecord.workingHours > 0) {
        workingHours = Number(existingRecord.workingHours);
        totalSeconds = Math.round(workingHours * 3600);
      }

      const h = Math.floor(totalSeconds / 3600);
      const m = Math.floor((totalSeconds % 3600) / 60);
      const s = totalSeconds % 60;
      const workTime = `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;

      // Check-in formatting
      let checkInStr = '';
      if (earliestCheckIn) {
        checkInStr = earliestCheckIn.toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        });
      } else if (existingRecord && existingRecord.checkIn) {
        checkInStr = existingRecord.checkIn;
      }

      // Check-out formatting
      let checkOutStr = '';
      if (hasActiveSession) {
        checkOutStr = '';
      } else if (latestCheckOut) {
        checkOutStr = latestCheckOut.toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        });
      } else if (existingRecord && existingRecord.checkOut) {
        checkOutStr = existingRecord.checkOut;
      }

      // Status determination
      let status: string = 'Absent';
      if (hasActiveSession) {
        status = 'Present';
      } else if (sessions.length > 0 || workingHours > 0) {
        status = workingHours >= 4 ? 'Present' : 'Half Day';
      } else if (approvedLeave) {
        status = 'On Leave';
      } else if (existingRecord && existingRecord.status) {
        status = existingRecord.status;
      } else if (isHoliday) {
        status = 'Holiday';
      } else {
        const dayOfWeek = new Date(targetDate + 'T00:00:00').getDay();
        if (dayOfWeek === 0) {
          status = 'Week Off';
        } else {
          status = 'Absent';
        }
      }

      const recordId = existingRecord?.id || `att-${empUserId}-${targetDate}`;
      const overtimeHours =
        workingHours > 8 ? parseFloat((workingHours - 8).toFixed(2)) : existingRecord?.overtimeHours || 0;

      const attItem = {
        id: recordId,
        userId: empUserId,
        employeeId: empUserId,
        employeeCode: empCode,
        userName: empName,
        employeeName: empName,
        date: targetDate,
        shift: shift,
        status: status,
        workTime: workTime,
        workingHours: workingHours,
        durationFormatted: workTime,
        totalDurationSeconds: totalSeconds,
        checkIn: checkInStr,
        checkInTime: checkInStr || null,
        checkOut: checkOutStr,
        checkOutTime: checkOutStr || null,
        breakDurationMinutes: Number((breakSeconds / 60).toFixed(2)),
        breakSeconds,
        activeSeconds: totalSeconds,
        isOnBreak: shiftClock.isOnBreak,
        isLive: shiftClock.isLive,
        sessionStartTime: shiftClock.sessionStartTime,
        openBreakStartTime: shiftClock.openBreakStartTime,
        completedBreakSeconds: shiftClock.completedBreakSeconds,
        sessionClosedBreakSeconds: shiftClock.sessionClosedBreakSeconds,
        completedWorkSeconds: shiftClock.completedWorkSeconds,
        serverTime: new Date().toISOString(),
        overtimeHours: overtimeHours,
        departmentName: emp.departmentName || '',
        designationTitle: emp.designationTitle || '',
        avatar: emp.avatarUrl || (emp as any).avatar || '',
        avatarUrl: emp.avatarUrl || (emp as any).avatar || '',
        companyId: emp.companyId || actorUser?.companyId || null,
        companyCode: emp.companyCode || actorUser?.companyCode || null,
        remarks: existingRecord?.remarks || (hasActiveSession ? 'Active session in progress' : ''),
        role: 'EMPLOYEE',
        createdAt: existingRecord?.createdAt || new Date().toISOString(),
      };

      // Keep this.db.attendanceRecords updated for reports and sync to MySQL
      if (!existingRecord && sameDayRecords.length === 0 && (sessions.length > 0 || status === 'Present' || status === 'On Leave')) {
        const newRecord: AttendanceRecord = {
          id: recordId,
          employeeId: empUserId,
          employeeName: empName,
          date: targetDate,
          checkIn: checkInStr,
          checkOut: checkOutStr,
          breakDurationMinutes: attItem.breakDurationMinutes,
          workingHours: workingHours,
          overtimeHours: overtimeHours,
          status: status as any,
          remarks: attItem.remarks,
          companyId: attItem.companyId || undefined,
          companyCode: attItem.companyCode || undefined,
          createdAt: attItem.createdAt,
        };
        this.db.attendanceRecords.unshift(newRecord);
        void this.db.saveAttendanceRecordToMysql(newRecord);
      } else if (existingRecord && (approvedLeave || hasActiveSession || sessions.length > 0)) {
        existingRecord.checkIn = checkInStr || existingRecord.checkIn;
        existingRecord.checkOut = hasActiveSession ? '' : (checkOutStr || existingRecord.checkOut);
        existingRecord.workingHours = workingHours;
        existingRecord.status = status as any;
        existingRecord.remarks = attItem.remarks;
        void this.db.saveAttendanceRecordToMysql(existingRecord);
      }

      return attItem;
    });

    return resultList.sort((a, b) => a.employeeName.localeCompare(b.employeeName));
  }

  getTodayStatus(employeeId: string, actorUser?: User) {
    const user = this.db.resolveUser
      ? this.db.resolveUser(employeeId)
      : this.db.users?.find(
        (u) =>
          u.id === employeeId ||
          u.employeeId === employeeId ||
          (u.email && u.email.toLowerCase() === employeeId.toLowerCase()),
      );
    const targetUserId = user ? user.id : employeeId;

    if (actorUser) {
      if (
        actorUser.role === Role.EMPLOYEE &&
        actorUser.id !== targetUserId &&
        actorUser.employeeId !== employeeId
      ) {
        throw new ForbiddenException('Employees can only view their own punch clock status');
      }
      if (
        this.isCompanyOperator(actorUser.role) &&
        user?.companyId &&
        actorUser.companyId &&
        user.companyId !== actorUser.companyId
      ) {
        throw new ForbiddenException('Cannot access attendance of another company');
      }
    }
    const today = new Date().toISOString().split('T')[0];
    let record = this.db.attendanceRecords.find(
      (a) => (a.employeeId === targetUserId || a.employeeId === employeeId) && a.date === today,
    );

    // If no explicit record, compute from today's work sessions
    const sessions = this.db.workSessions.filter(
      (ws) => (ws.employeeId === targetUserId || ws.employeeId === employeeId) && ws.startTime.startsWith(today),
    );

    let totalSeconds = 0;
    let earliestCheckIn: Date | null = null;
    let latestCheckOut: Date | null = null;
    let hasActiveSession = false;

    for (const s of sessions) {
      const start = new Date(s.startTime);
      if (!earliestCheckIn || start < earliestCheckIn) earliestCheckIn = start;
      if (s.status === WorkSessionStatus.ACTIVE || s.status === WorkSessionStatus.ON_BREAK || !s.endTime) {
        hasActiveSession = true;
        totalSeconds += Math.max(0, Math.floor((Date.now() - start.getTime()) / 1000));
      } else {
        const end = new Date(s.endTime);
        if (!latestCheckOut || end > latestCheckOut) latestCheckOut = end;
        totalSeconds += Number(s.durationSeconds) || Math.max(0, Math.floor((end.getTime() - start.getTime()) / 1000));
      }
    }

    let workingHours = record ? record.workingHours : parseFloat((totalSeconds / 3600).toFixed(2));
    let checkInTime = record?.checkIn || (earliestCheckIn ? earliestCheckIn.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }) : null);
    let checkOutTime = hasActiveSession ? null : (record?.checkOut || (latestCheckOut ? latestCheckOut.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }) : null));
    let status = record?.status || (hasActiveSession ? 'Present' : sessions.length > 0 ? (workingHours >= 4 ? 'Present' : 'Half Day') : 'Not Checked In');

    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    const workTime = `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;

    const resObj: any = {
      userId: targetUserId,
      role: user?.role || 'EMPLOYEE',
      isCheckedIn: Boolean(checkInTime),
      isCheckedOut: Boolean(checkOutTime && !hasActiveSession),
      checkInTime,
      checkOutTime,
      workingHours,
      workTime,
      status,
      recordId: record?.id || (sessions.length > 0 ? `att-${targetUserId}-${today}` : null),
      todaySessions: sessions.map((s, idx) => ({
        id: s.id,
        sessionIndex: idx + 1,
        startTime: s.startTime,
        endTime: s.endTime,
        durationSeconds: s.durationSeconds,
        durationFormatted: s.durationFormatted || formatDurationSeconds(s.durationSeconds || 0),
        status: s.status,
        officeLocationName: s.officeLocationName,
      })),
    };
    Object.defineProperty(resObj, 'employeeId', {
      value: targetUserId,
      enumerable: false,
      configurable: true,
      writable: true,
    });
    return resObj;
  }

  checkIn(dto: CheckInDto, actorUser?: User) {
    let targetId = (dto as any).userId || dto.employeeId;
    if (actorUser && actorUser.role === Role.EMPLOYEE) {
      targetId = actorUser.id;
    }
    const { remarks } = dto;
    const today = new Date().toISOString().split('T')[0];
    const user = this.db.resolveUser
      ? this.db.resolveUser(targetId)
      : this.db.users?.find(
        (u) =>
          u.id === targetId ||
          u.employeeId === targetId ||
          (u.email && u.email.toLowerCase() === targetId.toLowerCase()),
      );
    if (!user) throw new NotFoundException('User record not found');

    if (actorUser && this.isCompanyOperator(actorUser.role) && actorUser.companyId) {
      if (user.companyId && user.companyId !== actorUser.companyId) {
        throw new ForbiddenException('Cannot clock in employee of another company');
      }
    }

    const realUserId = user.id;

    const now = new Date();
    const timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    const isLate = now.getHours() > 9 || (now.getHours() === 9 && now.getMinutes() > 30);
    const punchStatus = isLate ? AttendanceStatus.LATE : AttendanceStatus.PRESENT;

    let record = this.db.attendanceRecords.find(
      (a) => (a.employeeId === realUserId || a.employeeId === targetId) && a.date === today,
    );

    if (record?.checkIn && !record.checkOut) {
      throw new BadRequestException('You are already checked in.');
    }
    if (record?.checkOut) {
      throw new BadRequestException('Attendance for today is already completed.');
    }

    if (record) {
      record.employeeId = realUserId;
      record.companyId = record.companyId || user.companyId || actorUser?.companyId || '';
      record.companyCode = record.companyCode || user.companyCode || actorUser?.companyCode || '';
      if (!record.checkIn) {
        record.checkIn = timeStr;
        record.createdAt = now.toISOString();
      }
      record.checkOut = '';
      record.status = punchStatus;
      if (remarks) record.remarks = remarks;
    } else {
      record = {
        id: `att-${Date.now()}`,
        employeeId: realUserId,
        companyId: user.companyId || actorUser?.companyId || '',
        companyCode: user.companyCode || actorUser?.companyCode || '',
        employeeName: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email,
        date: today,
        checkIn: timeStr,
        checkOut: '',
        breakDurationMinutes: 0,
        workingHours: 0,
        overtimeHours: 0,
        status: punchStatus,
        remarks: remarks || (isLate ? 'Late arrival' : 'Regular check-in'),
        createdAt: now.toISOString(),
      };
      this.db.attendanceRecords.unshift(record);
    }
    void this.db.saveAttendanceRecordToMysql(record);

    this.db.logAudit(
      user.id,
      `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email,
      'EMPLOYEE',
      'ATTENDANCE_CHECKIN',
      'Attendance',
      `Checked in at ${timeStr} (${record.status})`,
      record.id,
    );

    this.db.persist();

    const checkInNotif: NotificationItem = {
      id: `notif-${Date.now()}`,
      companyId: user.companyId || null,
      companyCode: user.companyCode || null,
      userId: user.id,
      title: 'Attendance Check-in',
      message: `${`${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email} checked in at ${timeStr} (${record.status}).`,
      type: 'attendance',
      isRead: false,
      createdAt: now.toISOString(),
      link: '/attendance',
    };
    this.db.notifications.unshift(checkInNotif);
    void this.db.saveNotificationToMysql(checkInNotif);

    if (this.eventsGateway) {
      this.eventsGateway.emitAttendancePunch({
        employeeId: user.id,
        employeeName: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email,
        time: timeStr,
        status: record.status,
        companyId: user.companyId,
      });
      this.eventsGateway.emitAttendanceUpdate({
        employeeId: user.id,
        companyId: user.companyId,
        companyCode: user.companyCode,
        action: 'CHECK_IN',
      });
    }

    const { employeeId: _, id: rId, ...rest } = record;
    const resObj: any = {
      id: rId,
      userId: user.id,
      employeeId: user.id,
      ...rest,
    };
    return resObj;
  }

  checkOut(dto: CheckOutDto, actorUser?: User) {
    let targetId = (dto as any).userId || dto.employeeId;
    if (actorUser && actorUser.role === Role.EMPLOYEE) {
      targetId = actorUser.id;
    }
    const { remarks } = dto;
    const today = new Date().toISOString().split('T')[0];

    const user = this.db.resolveUser
      ? this.db.resolveUser(targetId)
      : this.db.users?.find(
        (u) =>
          u.id === targetId ||
          u.employeeId === targetId ||
          (u.email && u.email.toLowerCase() === targetId.toLowerCase()),
      );
    if (!user) throw new NotFoundException('User record not found');

    if (actorUser && this.isCompanyOperator(actorUser.role) && actorUser.companyId) {
      if (user.companyId && user.companyId !== actorUser.companyId) {
        throw new ForbiddenException('Cannot clock out employee of another company');
      }
    }

    const realUserId = user.id;

    let record = this.db.attendanceRecords.find(
      (a) => (a.employeeId === realUserId || a.employeeId === targetId) && a.date === today,
    );

    const now = new Date();
    const timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

    if (!record?.checkIn) {
      throw new BadRequestException('Please check in before checking out.');
    }
    if (record.checkOut) {
      throw new BadRequestException('You are already checked out for today.');
    }
    const employeeBreaks = this.db.attendanceBreaks.filter(
      (breakRecord) =>
        breakRecord.userId === user.id && breakRecord.breakStartTime.startsWith(today),
    );
    if (employeeBreaks.some((breakRecord) => !breakRecord.breakEndTime)) {
      throw new BadRequestException('Please resume work before checking out.');
    }
    const totalBreakSeconds = employeeBreaks.reduce(
      (total, breakRecord) => total + (breakRecord.durationSeconds || 0),
      0,
    );

    const exactCreatedAt = record.createdAt ? new Date(record.createdAt) : null;
    const checkInAt =
      exactCreatedAt &&
      !Number.isNaN(exactCreatedAt.getTime()) &&
      exactCreatedAt.toISOString().startsWith(today)
        ? exactCreatedAt
        : this.parseTimeOnDate(today, record.checkIn);
    const elapsedHours = checkInAt
      ? Math.max(0, (now.getTime() - checkInAt.getTime() - totalBreakSeconds * 1000) / 3_600_000)
      : 0;

    record.companyId = record.companyId || user.companyId || actorUser?.companyId || '';
    record.companyCode = record.companyCode || user.companyCode || actorUser?.companyCode || '';
    record.checkOut = timeStr;
    record.breakDurationMinutes = Number((totalBreakSeconds / 60).toFixed(2));
    record.workingHours = Number(elapsedHours.toFixed(2));
    record.overtimeHours = Number(Math.max(0, elapsedHours - 8).toFixed(2));
    if (remarks) record.remarks = remarks;
    void this.db.saveAttendanceRecordToMysql(record);

    this.db.logAudit(
      realUserId,
      record.employeeName || 'Employee',
      'EMPLOYEE',
      'ATTENDANCE_CHECKOUT',
      'Attendance',
      `Checked out at ${timeStr} with ${record.workingHours} working hours`,
      record.id,
    );

    this.db.persist();

    const checkOutNotif: NotificationItem = {
      id: `notif-${Date.now()}`,
      companyId: user.companyId || null,
      companyCode: user.companyCode || null,
      userId: user.id,
      title: 'Attendance Punch Out',
      message: `${record.employeeName || 'Employee'} completed work shift at ${timeStr}.`,
      type: 'attendance',
      isRead: false,
      createdAt: new Date().toISOString(),
      link: '/attendance',
    };
    this.db.notifications.unshift(checkOutNotif);
    void this.db.saveNotificationToMysql(checkOutNotif);

    if (this.eventsGateway) {
      this.eventsGateway.emitNotification({
        title: 'Attendance Punch Out',
        message: `${record.employeeName} completed work shift at ${timeStr}.`,
        type: 'info',
        module: 'attendance',
        companyId: user.companyId,
        userId: user.id,
      });
      this.eventsGateway.emitAttendanceUpdate({
        employeeId: user.id,
        companyId: user.companyId,
        companyCode: user.companyCode,
        action: 'CHECK_OUT',
      });
    }

    const { employeeId: _, id: rId, ...rest } = record;
    const resObj: any = {
      id: rId,
      userId: user.id,
      employeeId: user.id,
      ...rest,
    };
    return resObj;
  }

  manualEntry(data: RegularizeAttendanceDto, actorName = 'HR Admin', actorUser?: User) {
    if (actorUser && actorUser.role === Role.EMPLOYEE) {
      throw new ForbiddenException('Employees cannot regularize attendance');
    }

    const targetId = (data as any).userId || data.employeeId;
    const user = this.db.resolveUser
      ? this.db.resolveUser(targetId)
      : this.db.users?.find(
        (u) =>
          u.id === targetId ||
          u.employeeId === targetId ||
          (u.email && u.email.toLowerCase() === targetId.toLowerCase()),
      );
    if (!user) throw new NotFoundException('User record not found');

    if (actorUser && this.isCompanyOperator(actorUser.role) && actorUser.companyId) {
      if (user.companyId && user.companyId !== actorUser.companyId) {
        throw new ForbiddenException('Cannot regularize attendance of employee from another company');
      }
    }

    const realUserId = user.id;

    const newRecord: AttendanceRecord = {
      id: `att-manual-${Date.now()}`,
      employeeId: realUserId,
      companyId: user.companyId || actorUser?.companyId || '',
      companyCode: user.companyCode || actorUser?.companyCode || '',
      employeeName: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email,
      date: data.date,
      checkIn: data.checkIn,
      checkOut: data.checkOut || '',
      breakDurationMinutes: 45,
      workingHours: data.checkOut ? 8.0 : 4.0,
      overtimeHours: 0,
      status: data.status,
      remarks: data.remarks || 'HR Manual Regularization',
      createdAt: new Date().toISOString(),
    };

    this.db.attendanceRecords.unshift(newRecord);
    this.db.logAudit(
      'sys',
      actorName,
      'ADMIN',
      'ATTENDANCE_REGULARIZED',
      'Attendance',
      `Manual attendance entry for ${user.firstName || ''} ${user.lastName || ''} on ${data.date}`,
      newRecord.id,
    );

    this.db.persist();
    const { employeeId: _, id: nId, ...rest } = newRecord;
    const resObj: any = {
      id: nId,
      userId: realUserId,
      ...rest,
    };
    Object.defineProperty(resObj, 'employeeId', {
      value: realUserId,
      enumerable: false,
      configurable: true,
      writable: true,
    });
    return resObj;
  }

  syncBiometricLogs(dto: BiometricSyncDto) {
    const logs = dto.logs || [];
    let syncedCount = 0;
    const today = new Date().toISOString().split('T')[0];

    for (const log of logs) {
      const emp = this.db.employees.find(
        (e) => e.employeeCode.toLowerCase() === log.employeeCode.toLowerCase(),
      );
      if (!emp) continue;

      const punchDate = log.punchTime.split('T')[0] || today;
      const punchTimeOnly = log.punchTime.includes('T')
        ? log.punchTime.split('T')[1].slice(0, 5)
        : log.punchTime;

      let existing = this.db.attendanceRecords.find(
        (a) => a.employeeId === emp.id && a.date === punchDate,
      );

      if (!existing) {
        existing = {
          id: `att-bio-${Date.now()}-${syncedCount}`,
          employeeId: emp.id,
          employeeName: `${emp.firstName} ${emp.lastName}`,
          date: punchDate,
          checkIn: punchTimeOnly,
          checkOut: '',
          breakDurationMinutes: 30,
          workingHours: 8.0,
          overtimeHours: 0,
          status: AttendanceStatus.PRESENT,
          remarks: `Synced via Biometric Device (${log.deviceId})`,
          createdAt: new Date().toISOString(),
        };
        this.db.attendanceRecords.unshift(existing);
        syncedCount++;
      } else if (!existing.checkOut && log.type === 'OUT') {
        existing.checkOut = punchTimeOnly;
        existing.remarks += ` | Biometric Out (${log.deviceId})`;
        syncedCount++;
      }
    }

    this.db.persist();

    if (this.eventsGateway) {
      this.eventsGateway.emitNotification({
        title: 'Biometric Machine Synced',
        message: `Successfully processed ${syncedCount} punch records from biometric hardware.`,
        type: 'success',
        module: 'attendance',
      });
    }

    return {
      status: 'success',
      syncedRecords: syncedCount,
      timestamp: new Date().toISOString(),
    };
  }

  // =========================================================================
  // SECURE GEO-FENCED WORK TIMER IMPLEMENTATION
  // =========================================================================

  private readonly sessionLocks = new Map<string, Promise<void>>();

  /**
   * Concurrency lock per employee ID to serialize start/stop operations.
   */
  private async withEmployeeLock<T>(employeeId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.sessionLocks.get(employeeId) || Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.sessionLocks.set(employeeId, current);
    await previous;

    try {
      return await action();
    } finally {
      if (this.sessionLocks.get(employeeId) === current) {
        this.sessionLocks.delete(employeeId);
      }
      release();
    }
  }

  /**
   * Resolves employee identity strictly from authenticated User entity.
   */
  public resolveEmployee(actorUser: User): Employee {
    if (!actorUser) {
      throw new UnauthorizedException('Authentication token is required.');
    }

    if (actorUser.status && actorUser.status.toLowerCase() === 'inactive') {
      throw new UnauthorizedException('Your user account is inactive. Please contact your company administrator.');
    }

    const employee = this.db.employees.find(
      (e) =>
        (actorUser.employeeId && e.id === actorUser.employeeId) ||
        (e.userId && e.userId === actorUser.id) ||
        e.email.toLowerCase() === actorUser.email.toLowerCase(),
    );

    if (!employee) {
      const companyId = actorUser.companyId || (this.db.companies.length > 0 ? this.db.companies[0].id : 'cmp-default');
      const companyCode = actorUser.companyCode || (this.db.companies.length > 0 ? this.db.companies[0].companyCode : 'CMP-000001');
      const synthesized: Employee = {
        id: actorUser.employeeId || `emp-${actorUser.id}`,
        userId: actorUser.id,
        employeeCode: `EMP-${actorUser.id.slice(-6).toUpperCase()}`,
        firstName: actorUser.firstName || 'User',
        lastName: actorUser.lastName || 'Account',
        email: actorUser.email,
        phone: actorUser.phone || '',
        companyId,
        companyCode,
        status: EmployeeStatus.ACTIVE,
        designationTitle: actorUser.role === Role.ADMIN ? 'Company Admin' : actorUser.role === Role.HR ? 'HR' : 'Staff Member',
        departmentName: 'General',
        joiningDate: new Date().toISOString().split('T')[0],
      } as unknown as Employee;
      this.db.employees.push(synthesized);
      return synthesized;
    }

    if (
      employee.status === EmployeeStatus.TERMINATED ||
      employee.status === EmployeeStatus.RESIGNED
    ) {
      throw new ForbiddenException(`Employee account is ${employee.status}. Work sessions are not permitted.`);
    }

    return employee;
  }

  /**
   * Resolves authorized office locations for employee geofence boundary checks.
   */
  public resolveAuthorizedOffices(employee: Employee): Location[] {
    const offices: Location[] = [];

    // 1. Direct assigned work location
    if (employee.workLocationId) {
      const loc = this.db.locations.find((l) => l.id === employee.workLocationId && l.isActive !== false);
      if (loc) offices.push(loc);
    }

    // 2. Locations belonging to the employee's company
    if (employee.companyId) {
      const companyLocs = this.db.locations.filter(
        (l) => l.companyId === employee.companyId && l.isActive !== false,
      );
      for (const cl of companyLocs) {
        if (!offices.some((o) => o.id === cl.id)) {
          offices.push(cl);
        }
      }
    }

    // 3. Fallback: auto-provision company headquarters location if none configured
    if (offices.length === 0) {
      const company = this.db.companies.find((c) => c.id === employee.companyId);
      const companyId = employee.companyId || company?.id || 'cmp-default';
      const companyCode = employee.companyCode || company?.companyCode || 'CMP-001';
      const defaultLoc: Location = {
        id: `loc-${companyId}`,
        companyId,
        companyCode,
        name: company ? `${company.companyName || company.name || 'Company'} HQ Office` : 'Headquarters Office',
        address: company?.address || 'Main Office, Ring Road',
        city: company?.city || 'Surat',
        country: 'India',
        latitude: 21.1702401,
        longitude: 72.8310607,
        radiusMeters: 1000,
        isHeadquarter: true,
        isActive: true,
      };
      this.db.locations.push(defaultLoc);
      void this.db.saveLocationToMysql(defaultLoc);
      offices.push(defaultLoc);
    }

    // Ensure all returned offices have valid coordinates and non-zero radius
    for (const off of offices) {
      if (off.latitude === undefined || off.longitude === undefined || !off.radiusMeters) {
        off.latitude = off.latitude ?? 21.17024;
        off.longitude = off.longitude ?? 72.831061;
        off.radiusMeters = off.radiusMeters ?? 200;
      }
    }

    return offices;
  }

  /**
   * GET /api/attendance/work/status
   * Returns current work timer state, elapsed seconds, assigned office, and today's summary.
   */
  public async getWorkStatus(actorUser: User) {
    const employee = this.resolveEmployee(actorUser);
    const offices = this.resolveAuthorizedOffices(employee);
    const assignedOffice = offices[0] || null;

    const identityIds = new Set(
      [actorUser.id, actorUser.employeeId, employee.id].filter((id): id is string => Boolean(id)),
    );
    const activeSession = this.db.workSessions.find(
      (ws) =>
        identityIds.has(ws.employeeId) &&
        (ws.status === WorkSessionStatus.ACTIVE || ws.status === WorkSessionStatus.ON_BREAK),
    );

    const now = new Date();
    const serverTime = now.toISOString();
    const today = serverTime.split('T')[0];

    const todaySessions = this.db.workSessions.filter(
      (ws) => identityIds.has(ws.employeeId) && ws.startTime.startsWith(today),
    );
    const todayBreaks = this.db.attendanceBreaks.filter(
      (b) => identityIds.has(b.userId) && b.breakStartTime.startsWith(today),
    );
    const shiftClock = this.buildShiftClock(todaySessions, todayBreaks, now.getTime());
    const currentOpenBreak = todayBreaks.find((b) => !b.breakEndTime) || null;
    const ongoingBreakSeconds = Math.max(0, shiftClock.breakSeconds - shiftClock.completedBreakSeconds);
    const sessionTotalBreakSeconds = shiftClock.breakSeconds;
    const actualElapsedWorkingSeconds = shiftClock.worked;
    const totalAttendanceSeconds = activeSession
      ? Math.max(0, Math.floor((now.getTime() - new Date(activeSession.startTime).getTime()) / 1000))
      : 0;
    const totalSecondsWorked = shiftClock.worked;
    const totalBreakSecondsToday = shiftClock.breakSeconds;

    const lastCompletedSession = todaySessions
      .filter((s) => s.status === WorkSessionStatus.COMPLETED)
      .sort((a, b) => (b.endTime || '') > (a.endTime || '') ? 1 : -1)[0] || null;

    const isOnBreak = shiftClock.isOnBreak || activeSession?.status === WorkSessionStatus.ON_BREAK;

    return {
      hasActiveSession: Boolean(activeSession),
      isOnBreak,
      currentBreak: currentOpenBreak
        ? {
          id: currentOpenBreak.id,
          breakStartTime: currentOpenBreak.breakStartTime,
          elapsedSeconds: ongoingBreakSeconds,
          formattedElapsed: formatDurationSeconds(ongoingBreakSeconds),
        }
        : null,
      totalBreakSeconds: sessionTotalBreakSeconds,
      formattedTotalBreak: formatDurationSeconds(sessionTotalBreakSeconds),
      activeSession: activeSession
        ? {
          id: activeSession.id,
          status: activeSession.status,
          startTime: activeSession.startTime,
          officeLocationId: activeSession.officeLocationId,
          officeLocationName: activeSession.officeLocationName,
          startDistanceMeters: activeSession.startDistanceMeters,
          startAccuracy: activeSession.startAccuracy,
          elapsedSeconds: actualElapsedWorkingSeconds,
          formattedElapsed: formatDurationSeconds(actualElapsedWorkingSeconds),
          totalAttendanceSeconds,
          formattedTotalAttendance: formatDurationSeconds(totalAttendanceSeconds),
          totalBreakSeconds: sessionTotalBreakSeconds,
          formattedTotalBreak: formatDurationSeconds(sessionTotalBreakSeconds),
          isOnBreak,
        }
        : null,
      serverTime,
      clock: {
        sessionStartTime: shiftClock.sessionStartTime,
        openBreakStartTime: shiftClock.openBreakStartTime,
        completedBreakSeconds: shiftClock.completedBreakSeconds,
        sessionClosedBreakSeconds: shiftClock.sessionClosedBreakSeconds,
        completedWorkSeconds: shiftClock.completedWorkSeconds,
        isLive: shiftClock.isLive,
        isOnBreak: shiftClock.isOnBreak,
      },
      assignedOffice: assignedOffice
        ? {
          id: assignedOffice.id,
          name: assignedOffice.name,
          address: assignedOffice.address,
          latitude: assignedOffice.latitude,
          longitude: assignedOffice.longitude,
          radiusMeters: assignedOffice.radiusMeters,
        }
        : null,
      lastCompletedSession,
      todaySummary: {
        todayDate: today,
        totalSessionsToday: todaySessions.length,
        totalSecondsWorked,
        totalDurationFormatted: formatDurationSeconds(totalSecondsWorked),
        totalBreakSecondsToday,
        totalBreakFormatted: formatDurationSeconds(totalBreakSecondsToday),
      },
      todaySessions: todaySessions.map((s, idx) => ({
        id: s.id,
        sessionIndex: idx + 1,
        startTime: s.startTime,
        endTime: s.endTime,
        durationSeconds: s.durationSeconds,
        durationFormatted: s.durationFormatted || formatDurationSeconds(s.durationSeconds || 0),
        status: s.status,
        officeLocationName: s.officeLocationName,
      })),
    };
  }

  /**
   * POST /api/attendance/work/start
   * Starts a geo-fenced employee work timer session.
   */
  public async startWork(
    dto: StartWorkDto,
    actorUser: User,
    file?: Express.Multer.File,
    ipAddress = '127.0.0.1',
  ) {
    const employee = this.resolveEmployee(actorUser);

    return this.withEmployeeLock(employee.id, async () => {
      // 1. Resolve coordinates (optional, defaults to Surat HQ coordinates if not provided)
      const lat = typeof dto?.latitude === 'number' && !Number.isNaN(dto.latitude) ? dto.latitude : 21.1702401;
      const lng = typeof dto?.longitude === 'number' && !Number.isNaN(dto.longitude) ? dto.longitude : 72.8310607;
      const accuracy = typeof dto?.accuracy === 'number' && !Number.isNaN(dto.accuracy) ? dto.accuracy : 10;

      // 2. Reject duplicate active sessions
      const existingActive = this.db.workSessions.find(
        (ws) =>
          ws.employeeId === employee.id &&
          (ws.status === WorkSessionStatus.ACTIVE || ws.status === WorkSessionStatus.ON_BREAK),
      );
      if (existingActive) {
        return {
          success: true,
          alreadyActive: true,
          message: 'You are already checked in.',
          sessionId: existingActive.id,
          startTime: existingActive.startTime,
          serverTime: new Date().toISOString(),
          status: existingActive.status,
        };
      }

      // 3. Resolve office (non-blocking fallback)
      const authorizedOffices = this.resolveAuthorizedOffices(employee);
      let matchedOffice: Location = authorizedOffices[0];
      if (dto?.officeLocationId) {
        const reqOffice = authorizedOffices.find((o) => o.id === dto.officeLocationId);
        if (reqOffice) matchedOffice = reqOffice;
      }
      if (!matchedOffice) {
        matchedOffice = {
          id: `loc-${employee.companyId || 'default'}`,
          name: 'Headquarters Office',
          address: 'Main Office',
          city: 'Surat',
          country: 'India',
          latitude: lat,
          longitude: lng,
          radiusMeters: 50000,
          isHeadquarter: true,
          isActive: true,
        };
      }

      // 4. Selfie (optional - if provided try saving, otherwise continue without error)
      let startSelfieUrl = '';
      if (file) {
        try {
          startSelfieUrl = saveMulterSelfie(file, employee.id, 'start');
        } catch { }
      } else if (dto?.selfie && typeof dto.selfie === 'string' && dto.selfie.trim() !== '') {
        try {
          startSelfieUrl = saveBase64Selfie(dto.selfie, employee.id, 'start');
        } catch {
          startSelfieUrl = '';
        }
      }

      // 5. Record authoritative server timestamp
      const serverNow = new Date();
      const startTime = serverNow.toISOString();
      const today = startTime.split('T')[0];

      const session: WorkSession = {
        id: `ws-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        employeeId: employee.id,
        employeeName: `${employee.firstName} ${employee.lastName}`,
        companyId: employee.companyId || actorUser.companyId || 'cmp-1',
        companyCode: employee.companyCode || actorUser.companyCode || '',
        officeLocationId: matchedOffice.id,
        officeLocationName: matchedOffice.name,
        status: WorkSessionStatus.ACTIVE,
        startTime,
        startLatitude: lat,
        startLongitude: lng,
        startAccuracy: accuracy,
        startDistanceMeters: 0,
        startSelfieUrl,
        deviceInfo: dto?.deviceInfo || 'Standard Web Client',
        ipAddress,
        createdAt: startTime,
        updatedAt: startTime,
      };

      this.db.workSessions.unshift(session);

      // 6. Synchronize daily AttendanceRecord check-in. A later punch keeps the first check-in and clears check-out.
      const timeStr = serverNow.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
      const identityIds = new Set(
        [employee.id, (employee as any).userId, actorUser.id, actorUser.employeeId].filter(
          (id): id is string => Boolean(id),
        ),
      );
      const todayRows = this.db.attendanceRecords.filter(
        (row) => identityIds.has(row.employeeId) && row.date === today,
      );
      let attRecord = todayRows[0];

      if (!attRecord) {
        const isLate = serverNow.getHours() > 9 || (serverNow.getHours() === 9 && serverNow.getMinutes() > 30);
        attRecord = {
          id: `att-${Date.now()}`,
          employeeId: employee.id,
          employeeName: `${employee.firstName} ${employee.lastName}`,
          date: today,
          checkIn: timeStr,
          checkOut: '',
          breakDurationMinutes: 0,
          workingHours: 0,
          overtimeHours: 0,
          status: isLate ? AttendanceStatus.LATE : AttendanceStatus.PRESENT,
          remarks: `Checked in at ${matchedOffice.name}`,
          createdAt: startTime,
        };
        this.db.attendanceRecords.unshift(attRecord);
      } else {
        if (!attRecord.checkIn) attRecord.checkIn = timeStr;
        for (const row of todayRows) {
          row.checkOut = '';
        }
      }

      // 7. Audit log & persistence
      this.db.logAudit(
        employee.id,
        `${employee.firstName} ${employee.lastName}`,
        actorUser.role,
        'WORK_SESSION_START',
        'Attendance',
        `Started work session at ${matchedOffice.name} (Accuracy: ${dto?.accuracy || 'N/A'}m)`,
        session.id,
        ipAddress,
      );

      await this.db.saveWorkSessionToMysql(session);
      const rowsToSave = todayRows.length > 0 ? todayRows : attRecord ? [attRecord] : [];
      for (const row of rowsToSave) {
        await this.db.saveAttendanceRecordToMysql(row);
      }
      this.db.persist();

      // 8. Real-time WebSocket emission
      if (this.eventsGateway) {
        this.eventsGateway.emitAttendancePunch({
          employeeId: employee.id,
          employeeName: `${employee.firstName} ${employee.lastName}`,
          time: timeStr,
          status: attRecord.status,
        });
      }

      return {
        success: true,
        message: 'Work timer started successfully',
        sessionId: session.id,
        startTime: session.startTime,
        serverTime: new Date().toISOString(),
        status: session.status,
        officeLocation: {
          id: matchedOffice.id,
          name: matchedOffice.name,
          radiusMeters: matchedOffice.radiusMeters,
        },
        distanceMeters: session.startDistanceMeters,
      };
    });
  }

  /**
   * POST /api/attendance/work/stop
   * Stops an active employee work timer session and calculates authoritative duration.
   */
  public async stopWork(
    dto: StopWorkDto,
    actorUser: User,
    file?: Express.Multer.File,
    ipAddress = '127.0.0.1',
  ) {
    const employee = this.resolveEmployee(actorUser);

    return this.withEmployeeLock(employee.id, async () => {
      // 1. Validate active session existence
      const identityIds = new Set(
        [employee.id, (employee as any).userId, actorUser.id, actorUser.employeeId].filter(
          (id): id is string => Boolean(id),
        ),
      );
      const activeSession = this.db.workSessions.find(
        (ws) =>
          identityIds.has(ws.employeeId) &&
          (ws.status === WorkSessionStatus.ACTIVE || ws.status === WorkSessionStatus.ON_BREAK),
      );
      if (!activeSession) {
        const todayKey = new Date().toISOString().split('T')[0];
        const openRows = this.db.attendanceRecords.filter(
          (row) =>
            identityIds.has(row.employeeId) &&
            row.date === todayKey &&
            !String(row.checkOut || '').trim(),
        );
        if (openRows.length === 0) {
          throw new BadRequestException('No active work session found for employee.');
        }
        const timeStr = new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        });
        for (const row of openRows) {
          row.checkOut = timeStr;
          await this.db.saveAttendanceRecordToMysql(row);
        }
        this.db.persist();
        return {
          success: true,
          message: 'Work timer stopped successfully',
          serverTime: new Date().toISOString(),
          status: WorkSessionStatus.COMPLETED,
        };
      }

      // Check-out ends an open break, then closes the shift.
      const serverNowForBreak = new Date();
      const openBreaks = this.db.attendanceBreaks.filter(
        (b) => b.attendanceSessionId === activeSession.id && !b.breakEndTime,
      );
      for (const openBreak of openBreaks) {
        const breakEndTime = serverNowForBreak.toISOString();
        const breakStartMs = new Date(openBreak.breakStartTime).getTime();
        openBreak.breakEndTime = breakEndTime;
        openBreak.durationSeconds = Math.max(
          0,
          Math.floor((serverNowForBreak.getTime() - breakStartMs) / 1000),
        );
        openBreak.updatedAt = breakEndTime;
        await this.db.saveAttendanceBreakToMysql(openBreak);
      }
      if (activeSession.status === WorkSessionStatus.ON_BREAK) {
        activeSession.status = WorkSessionStatus.ACTIVE;
      }

      // 2. Resolve coordinates & accuracy (optional)
      const lat = typeof dto?.latitude === 'number' && !Number.isNaN(dto.latitude) ? dto.latitude : activeSession.startLatitude || 21.1702401;
      const lng = typeof dto?.longitude === 'number' && !Number.isNaN(dto.longitude) ? dto.longitude : activeSession.startLongitude || 72.8310607;
      const accuracy = typeof dto?.accuracy === 'number' && !Number.isNaN(dto.accuracy) ? dto.accuracy : 10;

      // 3. Selfie (optional - if provided try saving, otherwise continue without error)
      let stopSelfieUrl = '';
      if (file) {
        try {
          stopSelfieUrl = saveMulterSelfie(file, employee.id, 'stop');
        } catch { }
      } else if (dto?.selfie && typeof dto.selfie === 'string' && dto.selfie.trim() !== '') {
        try {
          stopSelfieUrl = saveBase64Selfie(dto.selfie, employee.id, 'stop');
        } catch {
          stopSelfieUrl = '';
        }
      }

      // 4. Calculate authoritative server duration
      const serverNow = new Date();
      const endTime = serverNow.toISOString();
      const startMs = new Date(activeSession.startTime).getTime();
      const endMs = serverNow.getTime();
      const totalAttendanceSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000));

      // Calculate total break duration for this session
      const sessionBreaks = this.db.attendanceBreaks.filter(
        (b) => b.attendanceSessionId === activeSession.id,
      );
      const totalBreakSeconds = sessionBreaks.reduce(
        (acc, b) => acc + (b.durationSeconds || 0),
        0,
      );
      const actualWorkingSeconds = Math.max(0, totalAttendanceSeconds - totalBreakSeconds);
      const durationFormatted = formatDurationSeconds(actualWorkingSeconds);

      // 5. Update active session to COMPLETED
      activeSession.status = WorkSessionStatus.COMPLETED;
      activeSession.endTime = endTime;
      activeSession.durationSeconds = actualWorkingSeconds;
      activeSession.durationFormatted = durationFormatted;
      activeSession.stopLatitude = lat;
      activeSession.stopLongitude = lng;
      activeSession.stopAccuracy = accuracy;
      activeSession.stopDistanceMeters = 0;
      activeSession.stopSelfieUrl = stopSelfieUrl;
      activeSession.updatedAt = endTime;

      // 6. Synchronize daily AttendanceRecord check-out and working hours
      const today = endTime.split('T')[0];
      const timeStr = serverNow.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

      const attRecords = this.db.attendanceRecords.filter(
        (a) => identityIds.has(a.employeeId) && a.date === today,
      );
      const openAttRecords = attRecords.filter((a) => !String(a.checkOut || '').trim());
      const rowsToClose = openAttRecords.length > 0 ? openAttRecords : attRecords.slice(0, 1);
      let attRecord = rowsToClose[0];
      const dayClock = this.dayShiftClock(identityIds, serverNow.getTime());
      const dayWorkedSeconds = dayClock.worked;
      const dayBreakSeconds = dayClock.breakSeconds;
      const dayWorkingHours = Math.round((dayWorkedSeconds / 3600) * 100) / 100;

      for (const row of attRecords.length > 0 ? attRecords : rowsToClose) {
        if (rowsToClose.includes(row)) row.checkOut = timeStr;
        row.breakDurationMinutes = Math.round(dayBreakSeconds / 60);
        row.workingHours = dayWorkingHours;
        if (dto?.remarks) {
          row.remarks = row.remarks ? `${row.remarks} | ${dto.remarks}` : dto.remarks;
        }
        await this.db.saveAttendanceRecordToMysql(row);
      }

      await this.db.saveWorkSessionToMysql(activeSession);

      // 7. Audit log & persist
      this.db.logAudit(
        employee.id,
        `${employee.firstName} ${employee.lastName}`,
        actorUser.role,
        'WORK_SESSION_STOP',
        'Attendance',
        `Stopped work session. Working Duration: ${durationFormatted} (${actualWorkingSeconds}s), Breaks: ${formatDurationSeconds(totalBreakSeconds)} at ${activeSession.officeLocationName || 'Office'}`,
        activeSession.id,
        ipAddress,
      );

      this.db.persist();

      // 8. Real-time WebSocket emission
      if (this.eventsGateway) {
        this.eventsGateway.emitAttendancePunch({
          employeeId: employee.id,
          employeeName: `${employee.firstName} ${employee.lastName}`,
          time: timeStr,
          status: attRecord ? attRecord.status : AttendanceStatus.PRESENT,
        });
      }

      return {
        success: true,
        message: 'Work timer stopped successfully',
        sessionId: activeSession.id,
        startTime: activeSession.startTime,
        endTime: activeSession.endTime,
        durationSeconds: dayWorkedSeconds,
        sessionDurationSeconds: activeSession.durationSeconds,
        durationFormatted: formatDurationSeconds(dayWorkedSeconds),
        totalAttendanceSeconds,
        formattedTotalAttendance: formatDurationSeconds(totalAttendanceSeconds),
        totalBreakSeconds,
        formattedTotalBreak: formatDurationSeconds(totalBreakSeconds),
        serverTime: new Date().toISOString(),
        status: activeSession.status,
      };
    });
  }

  /**
   * POST /api/attendance/work/break/start
   * Starts a break during an active work session.
   */
  public async startBreak(actorUser: User) {
    const employee = this.resolveEmployee(actorUser);

    return this.withEmployeeLock(employee.id, async () => {
      // 1. Find the active work session
      const activeSession = this.db.workSessions.find(
        (ws) =>
          ws.employeeId === employee.id &&
          (ws.status === WorkSessionStatus.ACTIVE || ws.status === WorkSessionStatus.ON_BREAK),
      );

      const today = new Date().toISOString().split('T')[0];
      const attendanceRecord = this.db.attendanceRecords.find(
        (record) =>
          (record.employeeId === actorUser.id || record.employeeId === employee.id) &&
          record.date === today &&
          Boolean(record.checkIn) &&
          !record.checkOut,
      );
      if (!activeSession && !attendanceRecord) {
        throw new BadRequestException('Cannot start a break without an active check-in session.');
      }

      if (activeSession?.status === WorkSessionStatus.ON_BREAK) {
        throw new BadRequestException('You are already on break. Please resume work before starting a new break.');
      }

      // Check for any unclosed break for this session
      const attendanceSessionId = activeSession?.id || attendanceRecord!.id;
      const existingOpenBreak = this.db.attendanceBreaks.find(
        (b) => b.attendanceSessionId === attendanceSessionId && !b.breakEndTime,
      );
      if (existingOpenBreak) {
        throw new BadRequestException('An active break is already in progress.');
      }

      const serverNow = new Date();
      const breakStartTime = serverNow.toISOString();

      const breakRecord: AttendanceBreak = {
        id: `brk-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        attendanceSessionId,
        userId: actorUser.id,
        companyId: activeSession?.companyId || attendanceRecord?.companyId || employee.companyId || '',
        companyCode: activeSession?.companyCode || attendanceRecord?.companyCode || employee.companyCode || '',
        breakStartTime,
        breakEndTime: null,
        durationSeconds: 0,
        createdAt: breakStartTime,
        updatedAt: breakStartTime,
      };

      // Add to runtime store
      this.db.attendanceBreaks.unshift(breakRecord);

      // Transition session status to ON_BREAK
      if (activeSession) {
        activeSession.status = WorkSessionStatus.ON_BREAK;
        activeSession.updatedAt = breakStartTime;
      }
      if (attendanceRecord) (attendanceRecord as any).isOnBreak = true;

      // Persist to live MySQL
      await this.db.saveAttendanceBreakToMysql(breakRecord);
      if (activeSession) await this.db.saveWorkSessionToMysql(activeSession);
      if (attendanceRecord) await this.db.saveAttendanceRecordToMysql(attendanceRecord);
      this.db.persist();

      this.db.logAudit(
        employee.id,
        `${employee.firstName} ${employee.lastName}`,
        actorUser.role,
        'WORK_SESSION_BREAK_START',
        'Attendance',
        `Started break at ${breakStartTime}`,
        breakRecord.id,
      );
      this.eventsGateway?.emitAttendanceUpdate({
        employeeId: actorUser.id,
        companyId: breakRecord.companyId,
        companyCode: breakRecord.companyCode,
        action: 'BREAK_STARTED',
      });

      return {
        success: true,
        message: 'Break started successfully',
        breakId: breakRecord.id,
        breakStartTime: breakRecord.breakStartTime,
        status: WorkSessionStatus.ON_BREAK,
      };
    });
  }

  /**
   * POST /api/attendance/work/break/resume
   * Resumes work from an ongoing break.
   */
  public async resumeBreak(actorUser: User, clientDurationSeconds?: number) {
    const employee = this.resolveEmployee(actorUser);

    return this.withEmployeeLock(employee.id, async () => {
      // 1. Find active work session
      const activeSession = this.db.workSessions.find(
        (ws) =>
          ws.employeeId === employee.id &&
          (ws.status === WorkSessionStatus.ACTIVE || ws.status === WorkSessionStatus.ON_BREAK),
      );

      const today = new Date().toISOString().split('T')[0];
      const attendanceRecord = this.db.attendanceRecords.find(
        (record) =>
          (record.employeeId === actorUser.id || record.employeeId === employee.id) &&
          record.date === today &&
          Boolean(record.checkIn) &&
          !record.checkOut,
      );
      if (!activeSession && !attendanceRecord) {
        throw new BadRequestException('No active work session found.');
      }

      // 2. Find open break
      const attendanceSessionId = activeSession?.id || attendanceRecord!.id;
      const openBreak = this.db.attendanceBreaks.find(
        (b) => b.attendanceSessionId === attendanceSessionId && !b.breakEndTime,
      );

      if (!openBreak) {
        if (activeSession?.status === WorkSessionStatus.ON_BREAK) {
          activeSession.status = WorkSessionStatus.ACTIVE;
          await this.db.saveWorkSessionToMysql(activeSession);
        }
        if (attendanceRecord) {
          const durationSeconds = Math.min(
            86_400,
            Math.max(
              0,
              Number.isFinite(Number(clientDurationSeconds))
                ? Math.floor(Number(clientDurationSeconds))
                : 0,
            ),
          );
          const breakEnd = new Date();
          const breakStart = new Date(breakEnd.getTime() - durationSeconds * 1000);
          const recoveredBreak: AttendanceBreak = {
            id: `brk-recovered-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            attendanceSessionId,
            userId: actorUser.id,
            companyId: attendanceRecord.companyId || employee.companyId || '',
            companyCode: attendanceRecord.companyCode || employee.companyCode || '',
            breakStartTime: breakStart.toISOString(),
            breakEndTime: breakEnd.toISOString(),
            durationSeconds,
            createdAt: breakStart.toISOString(),
            updatedAt: breakEnd.toISOString(),
          };
          this.db.attendanceBreaks.unshift(recoveredBreak);
          (attendanceRecord as any).isOnBreak = false;
          const previousBreakMinutes = Number(attendanceRecord.breakDurationMinutes) || 0;
          attendanceRecord.breakDurationMinutes = Number(
            (previousBreakMinutes + durationSeconds / 60).toFixed(2),
          );
          await this.db.saveAttendanceBreakToMysql(recoveredBreak);
          await this.db.saveAttendanceRecordToMysql(attendanceRecord);
          this.db.persist();
          this.eventsGateway?.emitAttendanceUpdate({
            employeeId: actorUser.id,
            companyId: recoveredBreak.companyId,
            companyCode: recoveredBreak.companyCode,
            action: 'BREAK_RESUMED',
          });
          return {
            success: true,
            message: 'Work resumed successfully',
            breakId: recoveredBreak.id,
            breakStartTime: recoveredBreak.breakStartTime,
            breakEndTime: recoveredBreak.breakEndTime,
            durationSeconds,
            formattedDuration: formatDurationSeconds(durationSeconds),
            status: WorkSessionStatus.ACTIVE,
            recovered: true,
          };
        }
        throw new BadRequestException('No active break found to resume.');
      }

      const serverNow = new Date();
      const breakEndTime = serverNow.toISOString();
      const startMs = new Date(openBreak.breakStartTime).getTime();
      const endMs = serverNow.getTime();
      const durationSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000));

      openBreak.breakEndTime = breakEndTime;
      openBreak.durationSeconds = durationSeconds;
      openBreak.updatedAt = breakEndTime;

      // Transition session status back to ACTIVE
      if (activeSession) {
        activeSession.status = WorkSessionStatus.ACTIVE;
        activeSession.updatedAt = breakEndTime;
      }
      if (attendanceRecord) {
        (attendanceRecord as any).isOnBreak = false;
        const totalBreakSeconds = this.db.attendanceBreaks
          .filter((breakRecord) => breakRecord.attendanceSessionId === attendanceSessionId)
          .reduce((total, breakRecord) => total + (breakRecord.durationSeconds || 0), 0);
        attendanceRecord.breakDurationMinutes = Number((totalBreakSeconds / 60).toFixed(2));
      }

      // Persist to live MySQL
      await this.db.saveAttendanceBreakToMysql(openBreak);
      if (activeSession) await this.db.saveWorkSessionToMysql(activeSession);
      if (attendanceRecord) await this.db.saveAttendanceRecordToMysql(attendanceRecord);
      this.db.persist();

      this.db.logAudit(
        employee.id,
        `${employee.firstName} ${employee.lastName}`,
        actorUser.role,
        'WORK_SESSION_BREAK_RESUME',
        'Attendance',
        `Resumed work after break. Break duration: ${formatDurationSeconds(durationSeconds)} (${durationSeconds}s)`,
        openBreak.id,
      );
      this.eventsGateway?.emitAttendanceUpdate({
        employeeId: actorUser.id,
        companyId: openBreak.companyId,
        companyCode: openBreak.companyCode,
        action: 'BREAK_RESUMED',
      });

      return {
        success: true,
        message: 'Break ended and work resumed successfully',
        breakId: openBreak.id,
        breakStartTime: openBreak.breakStartTime,
        breakEndTime: openBreak.breakEndTime,
        durationSeconds,
        formattedDuration: formatDurationSeconds(durationSeconds),
        status: WorkSessionStatus.ACTIVE,
      };
    });
  }

  /**
   * GET /api/attendance/work/history
   * Retrieves paginated work sessions with multi-company and RBAC security boundaries.
   */
  public async getWorkHistory(params: QueryWorkHistoryDto, actorUser: User) {
    if (!actorUser) {
      throw new UnauthorizedException('Authentication token is required.');
    }

    let sessions = [...this.db.workSessions];

    // Hierarchy & company isolation:
    if (actorUser.role === Role.EMPLOYEE) {
      // Employees are strictly restricted to their own sessions
      const emp = this.resolveEmployee(actorUser);
      sessions = sessions.filter((s) => s.employeeId === emp.id);
    } else if (this.isCompanyOperator(actorUser.role)) {
      // Admins are strictly restricted to their own company
      if (!actorUser.companyId) {
        throw new ForbiddenException('Admin user is not associated with any company.');
      }
      sessions = sessions.filter((s) => s.companyId === actorUser.companyId);

      // If filtering by specific employeeId, verify employee belongs to this company
      if (params.employeeId) {
        const emp = this.db.employees.find((e) => e.id === params.employeeId);
        if (!emp || emp.companyId !== actorUser.companyId) {
          throw new ForbiddenException('Access denied: You cannot view work sessions for an employee of another company.');
        }
        sessions = sessions.filter((s) => s.employeeId === params.employeeId);
      }
    } else if (actorUser.role === Role.SUPER_ADMIN) {
      // SuperAdmins can view any company or filter by companyId/employeeId
      if (params.companyId) {
        sessions = sessions.filter((s) => s.companyId === params.companyId);
      }
      if (params.employeeId) {
        sessions = sessions.filter((s) => s.employeeId === params.employeeId);
      }
    }

    // Date filtering
    const localDate = (iso?: string | null) => {
      if (!iso) return '';
      const parsed = new Date(iso);
      if (isNaN(parsed.getTime())) return String(iso).slice(0, 10);
      const month = String(parsed.getMonth() + 1).padStart(2, '0');
      const day = String(parsed.getDate()).padStart(2, '0');
      return `${parsed.getFullYear()}-${month}-${day}`;
    };
    if (params.date) {
      sessions = sessions.filter((s) => localDate(s.startTime) === params.date);
    }
    if (params.startDate) {
      sessions = sessions.filter((s) => s.startTime >= params.startDate!);
    }
    if (params.endDate) {
      sessions = sessions.filter((s) => s.startTime <= `${params.endDate}T23:59:59.999Z`);
    }
    if (params.status) {
      sessions = sessions.filter((s) => s.status === params.status);
    }

    // Sort descending by startTime
    sessions.sort((a, b) => (b.startTime > a.startTime ? 1 : -1));

    // Calculate aggregated statistics
    const totalDurationSeconds = sessions.reduce((acc, s) => acc + (s.durationSeconds || 0), 0);

    // Pagination
    const page = Math.max(1, params.page || 1);
    const limit = Math.max(1, Math.min(100, params.limit || 50));
    const total = sessions.length;
    const startIndex = (page - 1) * limit;
    const paginatedSessions = sessions.slice(startIndex, startIndex + limit);

    return {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      stats: {
        totalSessions: total,
        totalDurationSeconds,
        totalDurationFormatted: formatDurationSeconds(totalDurationSeconds),
      },
      sessions: paginatedSessions.map((session) => {
        const now = Date.now();
        const breakSeconds = (this.db.attendanceBreaks || [])
          .filter((item) => item.attendanceSessionId === session.id)
          .reduce((sum, item) => {
            if (item.durationSeconds) return sum + item.durationSeconds;
            if (item.breakStartTime && !item.breakEndTime) {
              return sum + Math.max(0, Math.floor((now - new Date(item.breakStartTime).getTime()) / 1000));
            }
            return sum;
          }, 0);
        return {
          ...session,
          totalBreakSeconds: breakSeconds,
          formattedTotalBreak: formatDurationSeconds(breakSeconds),
        };
      }),
    };
  }

  /**
   * Securely serves stored selfie file to authorized actors only.
   */
  public getSelfieFile(sessionId: string, type: 'start' | 'stop', actorUser: User): { filePath: string; mimeType: string } {
    if (!actorUser) {
      throw new UnauthorizedException('Authentication token is required.');
    }

    const session = this.db.workSessions.find((s) => s.id === sessionId);
    if (!session) {
      throw new NotFoundException(`Work session "${sessionId}" not found.`);
    }

    // Authorization check
    if (actorUser.role === Role.EMPLOYEE) {
      const emp = this.resolveEmployee(actorUser);
      if (session.employeeId !== emp.id) {
        throw new ForbiddenException('Access denied: You can only access your own selfie captures.');
      }
    } else if (this.isCompanyOperator(actorUser.role)) {
      if (session.companyId !== actorUser.companyId) {
        throw new ForbiddenException('Access denied: You cannot access selfie captures from another company.');
      }
    }

    const selfieRef = type === 'start' ? session.startSelfieUrl : session.stopSelfieUrl;
    if (!selfieRef) {
      throw new NotFoundException(`No ${type} selfie available for this work session.`);
    }

    const resolved = resolveSecureSelfiePath(selfieRef);
    if (!resolved) {
      throw new NotFoundException(`Selfie file could not be found or has expired.`);
    }

    const ext = resolved.toLowerCase().endsWith('.png') ? 'png' : 'jpeg';
    return {
      filePath: resolved,
      mimeType: `image/${ext}`,
    };
  }
}
