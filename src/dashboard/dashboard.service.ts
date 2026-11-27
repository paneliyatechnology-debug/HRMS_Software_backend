import { Injectable } from '@nestjs/common';
import type { RowDataPacket } from 'mysql2';
import { indiaToday } from '../attendance/attendance.logic.js';
import { db } from '../config/database.js';
import { LeaveService } from '../leave/leave.service.js';
import { NoticeService } from '../notice/notice.service.js';
import type { UserRecord } from '../user/user.model.js';

@Injectable()
export class DashboardService {
  constructor(
    private readonly leaves: LeaveService,
    private readonly notices: NoticeService,
  ) {}

  async forUser(actor: UserRecord) {
    const today = indiaToday();
    if (actor.role === 'SUPER_ADMIN') {
      return this.superAdminOverview(today);
    }
    const companyId = actor.companyId || '';
    const office = actor.role === 'ADMIN' || actor.role === 'HR' || actor.role === 'MANAGER';
    const staff = companyId ? await this.staff(companyId, actor) : [];
    const staffIds = staff.map((person) => person.id);
    const attendance = companyId && staffIds.length ? await this.todayAttendance(companyId, staffIds, today) : [];
    const pending = companyId && office ? await this.pendingLeaves(companyId, staffIds) : { total: 0, data: [] as ReturnType<typeof toLeave>[] };
    const ownLeaves = companyId && !office ? await this.ownLeaves(companyId, actor.id) : [];
    const notices = companyId ? (await this.notices.listBoard(companyId, actor.id, actor.role === 'ADMIN' || actor.role === 'HR')).slice(0, 5) : [];
    const leaveBalance = companyId && !office ? await this.balance(companyId, actor.id) : null;
    const present = attendance.filter((row) => row.checkInAt);
    return {
      role: actor.role,
      date: today,
      stats: {
        totalStaff: office ? staff.length : 1,
        presentToday: present.length,
        workingNow: attendance.filter((row) => row.state === 'working').length,
        onBreak: attendance.filter((row) => row.state === 'break').length,
        pendingLeaves: office ? pending.total : ownLeaves.filter((row) => row.status === 'Pending').length,
        leaveBalance,
      },
      staff: office ? staff : staff.filter((person) => person.id === actor.id),
      pendingLeaves: office ? pending.data : [],
      leaves: office ? pending.data : ownLeaves,
      attendance,
      notices,
    };
  }

  private async superAdminOverview(today: string) {
    const safeQuery = async <T extends RowDataPacket>(sql: string, params: unknown[] = []): Promise<T[]> => {
      try {
        const [rows] = await db.query<T[]>(sql, params);
        return rows;
      } catch {
        return [];
      }
    };

    const [companies, plans, orders, support] = await Promise.all([
      safeQuery<RowDataPacket>(
        'SELECT id, name, email, industrySector, city, state, status, createdAt FROM companies ORDER BY createdAt DESC LIMIT 100',
      ),
      safeQuery<RowDataPacket>(
        'SELECT id, name, price, durationMonths, status, createdAt FROM plans ORDER BY createdAt DESC',
      ),
      safeQuery<RowDataPacket>(
        `SELECT o.id, o.companyId, c.name AS companyName, o.planId, o.planName, o.price, o.durationMonths,
                o.status, DATE_FORMAT(o.startsOn, '%Y-%m-%d') AS startsOn, DATE_FORMAT(o.endsOn, '%Y-%m-%d') AS endsOn,
                o.razorpayOrderId, o.createdAt
         FROM premium_orders o
         LEFT JOIN companies c ON c.id = o.companyId
         ORDER BY o.createdAt DESC LIMIT 200`,
      ),
      safeQuery<RowDataPacket>(
        'SELECT id, kind, name, email, phone, companyName, message, createdAt FROM support_requests ORDER BY createdAt DESC LIMIT 50',
      ),
    ]);

    const companyStatusCounts = { Active: 0, Pending: 0, Inactive: 0, Rejected: 0 };
    for (const c of companies) {
      const st = String(c.status || 'Active') as keyof typeof companyStatusCounts;
      if (st in companyStatusCounts) companyStatusCounts[st] += 1;
    }

    const orderStatusCounts = { Active: 0, Pending: 0, Expired: 0, Cancelled: 0 };
    let totalRevenue = 0;
    for (const o of orders) {
      const st = String(o.status || 'Pending') as keyof typeof orderStatusCounts;
      if (st in orderStatusCounts) orderStatusCounts[st] += 1;
      if (st === 'Active' || st === 'Expired') totalRevenue += Number(o.price || 0);
    }

    // Build last 6 months trend for orders & revenue
    const now = new Date();
    const monthlyMap = new Map<string, { key: string; label: string; orders: number; revenue: number }>();
    for (let i = 5; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleDateString('en-US', { month: 'short' });
      monthlyMap.set(key, { key, label, orders: 0, revenue: 0 });
    }
    for (const o of orders) {
      if (!o.createdAt) continue;
      const d = new Date(o.createdAt);
      if (Number.isNaN(d.getTime())) continue;
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const bucket = monthlyMap.get(key);
      if (bucket) {
        bucket.orders += 1;
        if (o.status === 'Active' || o.status === 'Expired') {
          bucket.revenue += Number(o.price || 0);
        }
      }
    }

    return {
      role: 'SUPER_ADMIN',
      date: today,
      stats: {
        totalCompanies: companies.length,
        activeCompanies: companyStatusCounts.Active,
        pendingCompanies: companyStatusCounts.Pending,
        rejectedCompanies: companyStatusCounts.Rejected + companyStatusCounts.Inactive,
        totalPlans: plans.length,
        activePlans: plans.filter((p) => p.status === 'Active').length,
        totalOrders: orders.length,
        activeOrders: orderStatusCounts.Active,
        pendingOrders: orderStatusCounts.Pending,
        totalRevenue,
        totalSupport: support.length,
      },
      companies: companies.slice(0, 6),
      plans: plans.slice(0, 10),
      orders: orders.slice(0, 6).map((o) => ({ ...o, price: Number(o.price || 0) })),
      support: support.slice(0, 6),
      charts: {
        monthlyOrders: Array.from(monthlyMap.values()),
        companyStatuses: Object.entries(companyStatusCounts).map(([status, count]) => ({ status, count })),
        orderStatuses: Object.entries(orderStatusCounts).map(([status, count]) => ({ status, count })),
      },
      staff: [],
      pendingLeaves: [],
      leaves: [],
      attendance: [],
      notices: [],
    };
  }

  private async staff(companyId: string, actor: UserRecord) {
    if (actor.role === 'EMPLOYEE') {
      const [rows] = await db.query<RowDataPacket[]>(
        `${STAFF_SELECT} WHERE u.companyId = ? AND u.id = ? AND u.deletedAt IS NULL LIMIT 1`,
        [companyId, actor.id],
      );
      return rows.map(toStaff);
    }
    if (actor.role === 'MANAGER') {
      const [rows] = await db.query<RowDataPacket[]>(
        `${STAFF_SELECT}
         JOIN team_members m ON m.userId = u.id
         JOIN teams t ON t.id = m.teamId
         WHERE t.companyId = ? AND t.leaderId = ? AND u.deletedAt IS NULL AND u.status = 'Active' AND u.role = 'EMPLOYEE'
         GROUP BY u.id
         ORDER BY u.firstName, u.lastName`,
        [companyId, actor.id],
      );
      return rows.map(toStaff);
    }
    const roles = actor.role === 'HR' ? ['EMPLOYEE'] : ['HR', 'MANAGER', 'EMPLOYEE'];
    const [rows] = await db.query<RowDataPacket[]>(
      `${STAFF_SELECT}
       WHERE u.companyId = ? AND u.deletedAt IS NULL AND u.status = 'Active' AND u.role IN (${roles.map(() => '?').join(',')})
       ORDER BY u.firstName, u.lastName`,
      [companyId, ...roles],
    );
    return rows.map(toStaff);
  }

  private async todayAttendance(companyId: string, userIds: string[], today: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT a.id, a.userId, a.status, a.checkInAt, a.checkOutAt, a.totalMinutes, a.workDate,
        TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
        (SELECT p.type FROM attendance_punches p WHERE p.attendanceId = a.id ORDER BY p.punchedAt DESC, p.createdAt DESC LIMIT 1) AS lastPunch
       FROM attendance a
       JOIN users u ON u.id = a.userId
       WHERE a.companyId = ? AND a.workDate = ? AND a.userId IN (${userIds.map(() => '?').join(',')})`,
      [companyId, today, ...userIds],
    );
    return rows.map((row) => {
      const lastPunch = String(row.lastPunch || '');
      const state = lastPunch === 'BREAK_START' ? 'break' : lastPunch === 'OUT' || row.checkOutAt ? 'done' : row.checkInAt ? 'working' : 'absent';
      return {
        id: String(row.id),
        userId: String(row.userId),
        userName: String(row.userName || '').trim(),
        status: String(row.status || ''),
        workDate: String(row.workDate).slice(0, 10),
        checkInAt: row.checkInAt ? new Date(row.checkInAt).toISOString() : null,
        checkOutAt: row.checkOutAt ? new Date(row.checkOutAt).toISOString() : null,
        totalMinutes: Number(row.totalMinutes || 0),
        lastPunch,
        state,
      };
    });
  }

  private async pendingLeaves(companyId: string, userIds: string[]) {
    if (!userIds.length) return { total: 0, data: [] };
    const [countRows] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM leave_requests WHERE companyId = ? AND status = 'Pending' AND userId IN (${userIds.map(() => '?').join(',')})`,
      [companyId, ...userIds],
    );
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT l.id, l.userId, TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
        l.leaveType, DATE_FORMAT(l.startDate, '%Y-%m-%d') AS startDate, DATE_FORMAT(l.endDate, '%Y-%m-%d') AS endDate,
        l.reason, l.status
       FROM leave_requests l
       JOIN users u ON u.id = l.userId
       WHERE l.companyId = ? AND l.status = 'Pending' AND l.userId IN (${userIds.map(() => '?').join(',')})
       ORDER BY l.createdAt DESC
       LIMIT 8`,
      [companyId, ...userIds],
    );
    return { total: Number(countRows[0]?.total || 0), data: rows.map(toLeave) };
  }

  private async ownLeaves(companyId: string, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT l.id, l.userId, TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
        l.leaveType, DATE_FORMAT(l.startDate, '%Y-%m-%d') AS startDate, DATE_FORMAT(l.endDate, '%Y-%m-%d') AS endDate,
        l.reason, l.status
       FROM leave_requests l
       JOIN users u ON u.id = l.userId
       WHERE l.companyId = ? AND l.userId = ? AND l.status IN ('Pending', 'Approved')
       ORDER BY l.createdAt DESC
       LIMIT 8`,
      [companyId, userId],
    );
    return rows.map(toLeave);
  }

  private async balance(companyId: string, userId: string) {
    const year = Number(indiaToday().slice(0, 4));
    const types = await this.leaves.listTypes(companyId, userId, year);
    const quota = types.yearlyDays;
    const taken = types.data.reduce((sum, item) => sum + Number(item.usedDays || 0), 0);
    return { quota, taken, available: Math.max(0, Math.round((quota - taken) * 10) / 10) };
  }
}

const STAFF_SELECT = `SELECT u.id, u.firstName, u.lastName, u.email, u.phone, u.role, u.status, u.companyId, u.avatarUrl
  FROM users u`;

function toStaff(row: RowDataPacket) {
  return {
    id: String(row.id),
    firstName: String(row.firstName || ''),
    lastName: String(row.lastName || ''),
    email: String(row.email || ''),
    phone: row.phone ? String(row.phone) : '',
    role: String(row.role),
    status: String(row.status),
    companyId: String(row.companyId || ''),
    avatarUrl: row.avatarUrl ? String(row.avatarUrl) : '',
  };
}

function toLeave(row: RowDataPacket) {
  return {
    id: String(row.id),
    userId: String(row.userId),
    userName: String(row.userName || '').trim(),
    leaveType: String(row.leaveType || ''),
    startDate: String(row.startDate),
    endDate: String(row.endDate),
    reason: row.reason ? String(row.reason) : '',
    status: String(row.status),
  };
}
