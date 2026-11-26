import { ForbiddenException } from '@nestjs/common';
import type { RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import { ACCESS_DENIED } from '../permission/permission.model.js';
import type { UserRecord, UserRole } from '../user/user.model.js';

export type IndustryFeature =
  | 'employee'
  | 'departments'
  | 'attendance'
  | 'leave'
  | 'payroll'
  | 'recruitment'
  | 'reports'
  | 'documents'
  | 'shift';

export type IndustryAction = 'view' | 'create' | 'edit' | 'delete' | 'manage' | 'approve' | 'apply' | 'own' | 'clock';

const CORPORATE_IT: Partial<Record<UserRole, Partial<Record<IndustryFeature, IndustryAction[]>>>> = {
  ADMIN: {
    employee: ['view', 'create', 'edit', 'delete'],
    departments: ['view', 'create', 'edit', 'delete'],
    attendance: ['view', 'manage'],
    leave: ['view', 'manage', 'approve'],
    payroll: ['view', 'manage'],
    recruitment: ['view', 'manage'],
    reports: ['view'],
    documents: ['view', 'manage'],
    shift: ['view', 'manage'],
  },
  HR: {
    employee: ['view', 'create', 'edit'],
    attendance: ['view', 'manage', 'clock'],
    leave: ['view', 'manage', 'approve', 'apply'],
    payroll: ['view', 'manage'],
    recruitment: ['view', 'manage'],
    reports: ['view'],
    documents: ['view'],
    shift: ['view'],
  },
  MANAGER: {
    employee: ['view'],
    attendance: ['view', 'clock'],
    leave: ['view', 'approve', 'apply'],
    recruitment: ['view'],
    reports: ['view'],
    shift: ['view', 'manage'],
  },
  SUPERVISOR: {
    employee: ['view'],
    attendance: ['view', 'manage', 'clock'],
    leave: ['view', 'approve', 'apply'],
    reports: ['view'],
    shift: ['view', 'manage'],
    documents: ['view'],
  },
  EMPLOYEE: {
    employee: ['own'],
    attendance: ['own', 'clock'],
    leave: ['own', 'apply'],
    payroll: ['own'],
    documents: ['own'],
    reports: ['own'],
  },
};

export const INDUSTRY_ACCESS: Record<string, Partial<Record<UserRole, Partial<Record<IndustryFeature, IndustryAction[]>>>>> = {
  CORPORATE_IT,
};

export function industryAccessFor(code?: string | null) {
  if (!code) return null;
  return INDUSTRY_ACCESS[code] || null;
}

export async function companyIndustryCode(companyId?: string | null) {
  if (!companyId) return null;
  const [rows] = await db.query<RowDataPacket[]>('SELECT industryId FROM companies WHERE id = ? LIMIT 1', [companyId]);
  return rows[0]?.industryId ? String(rows[0].industryId) : null;
}

export async function assertIndustryAction(actor: UserRecord, feature: IndustryFeature, action: IndustryAction) {
  if (actor.role === 'SUPER_ADMIN') return;
  const code = await companyIndustryCode(actor.companyId);
  const policy = industryAccessFor(code);
  if (!policy) return;
  const allowed = policy[actor.role]?.[feature] || [];
  if (!allowed.includes(action)) throw new ForbiddenException(ACCESS_DENIED);
}

export async function teamUserIds(actor: UserRecord) {
  if (!actor.companyId) return [actor.id];
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT DISTINCT u.id
     FROM users u
     JOIN team_members m ON m.userId = u.id
     JOIN teams t ON t.id = m.teamId
     WHERE t.companyId = ? AND u.deletedAt IS NULL AND u.status = 'Active'
       AND (t.leaderId = ? OR t.id IN (SELECT teamId FROM team_members WHERE userId = ?))`,
    [actor.companyId, actor.id, actor.id],
  );
  const ids = rows.map((row) => String(row.id));
  if (!ids.includes(actor.id)) ids.push(actor.id);
  return ids;
}

export async function assertTeamUser(actor: UserRecord, userId: string) {
  const ids = await teamUserIds(actor);
  if (!ids.includes(userId)) throw new ForbiddenException(ACCESS_DENIED);
}
