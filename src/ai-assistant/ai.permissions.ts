import { ForbiddenException } from '@nestjs/common';
import type { RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import { ACCESS_DENIED, hasPermission } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';
import type { AiToolContext } from './ai.model.js';

export function isAdminOrHrRole(roleUpper: string) {
  return ['ADMIN', 'HR', 'COMPANY_ADMIN', 'ORG_ADMIN'].includes(roleUpper);
}

export function isManagerRole(roleUpper: string) {
  return ['MANAGER', 'SUPERVISOR'].includes(roleUpper);
}

export function canManageAttendance(ctx: AiToolContext) {
  return isAdminOrHrRole(ctx.roleUpper) || hasPermission(ctx.actor.role, 'attendance.manage');
}

export function canManagePayroll(ctx: AiToolContext) {
  return isAdminOrHrRole(ctx.roleUpper) || hasPermission(ctx.actor.role, 'payroll.manage');
}

export function canManageLeaves(ctx: AiToolContext) {
  return isAdminOrHrRole(ctx.roleUpper) || hasPermission(ctx.actor.role, 'leave.manage');
}

export function canManageUsers(ctx: AiToolContext) {
  return isAdminOrHrRole(ctx.roleUpper) || hasPermission(ctx.actor.role, 'users.manage');
}

export function requireCompanyId(ctx: AiToolContext, requestedCompanyId?: string): string {
  if (ctx.roleUpper === 'SUPER_ADMIN') {
    if (!requestedCompanyId) {
      throw new ForbiddenException('Please specify a companyId for platform-level queries.');
    }
    return requestedCompanyId;
  }
  if (!ctx.companyId) {
    throw new ForbiddenException('Your account is not linked to any company.');
  }
  if (requestedCompanyId && requestedCompanyId !== ctx.companyId) {
    throw new ForbiddenException(ACCESS_DENIED);
  }
  return ctx.companyId;
}

export function assertCanViewEmployee(ctx: AiToolContext, targetUserId: string) {
  if (targetUserId === ctx.actor.id) return;
  if (isAdminOrHrRole(ctx.roleUpper) || hasPermission(ctx.actor.role, 'users.manage')) return;
  if (isManagerRole(ctx.roleUpper) && ctx.managedTeamUserIds.includes(targetUserId)) return;
  throw new ForbiddenException(ACCESS_DENIED);
}

export function assertCanViewSalary(ctx: AiToolContext, targetUserId: string) {
  if (ctx.roleUpper === 'SUPER_ADMIN') {
    throw new ForbiddenException('Super Admin cannot directly access confidential employee salary records.');
  }
  if (targetUserId === ctx.actor.id) return;
  if (canManagePayroll(ctx)) return;
  throw new ForbiddenException(ACCESS_DENIED);
}

export async function loadManagedTeamUserIds(actor: UserRecord): Promise<string[]> {
  const roleUpper = String(actor.role || '').toUpperCase();
  if (!actor.companyId || (!isManagerRole(roleUpper) && !isAdminOrHrRole(roleUpper))) {
    return [actor.id];
  }
  try {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT DISTINCT tm.userId
       FROM team_members tm
       INNER JOIN teams t ON t.id = tm.teamId
       WHERE t.companyId = ? AND t.managerId = ?`,
      [actor.companyId, actor.id],
    );
    const ids = new Set<string>([actor.id]);
    for (const r of rows) {
      if (r.userId) ids.add(String(r.userId));
    }
    const [selfRows] = await db.query<RowDataPacket[]>('SELECT departmentId FROM users WHERE id = ? LIMIT 1', [actor.id]);
    const deptId = selfRows[0]?.departmentId;
    if (deptId) {
      const [deptRows] = await db.query<RowDataPacket[]>(
        'SELECT id FROM users WHERE companyId = ? AND departmentId = ? AND deletedAt IS NULL',
        [actor.companyId, deptId],
      );
      for (const r of deptRows) {
        if (r.id) ids.add(String(r.id));
      }
    }
    return Array.from(ids);
  } catch {
    return [actor.id];
  }
}
