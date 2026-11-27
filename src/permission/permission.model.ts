import { ForbiddenException } from '@nestjs/common';
import type { UserRole } from '../user/user.model.js';

export const ACCESS_DENIED = 'You cannot access this data.';

export interface Permission {
  key: string;
  label: string;
}

const PERMISSIONS: Permission[] = [
  { key: 'platform.manage', label: 'Manage the HRMS platform' },
  { key: 'company.manage', label: 'Manage this company' },
  { key: 'users.manage', label: 'Add and manage users' },
  { key: 'workspace.admin', label: 'Open the admin workspace' },
  { key: 'workspace.hr', label: 'Open the HR workspace' },
  { key: 'workspace.employee', label: 'Open the employee workspace' },
  { key: 'profile.view', label: 'View own profile' },
  { key: 'plan.manage', label: 'Create and sell software plans' },
  { key: 'order.manage', label: 'Manage premium orders' },
  { key: 'premium.manage', label: 'View premium plans and order premium for this company' },
  { key: 'support.manage', label: 'View demo and contact requests' },
  { key: 'industry.manage', label: 'Create and configure industries' },
  { key: 'leave.apply', label: 'Apply own leave' },
  { key: 'leave.apply.other', label: 'Apply leave for another person' },
  { key: 'leave.manage', label: 'Accept or reject leave' },
  { key: 'leave.type.manage', label: 'Create, edit, delete, and list leave types' },
  { key: 'payroll.manage', label: 'Manage salary and payroll' },
  { key: 'payroll.own', label: 'View own payslips' },
  { key: 'attendance.manage', label: 'Manage company attendance' },
  { key: 'attendance.own', label: 'View and mark own attendance' },
  { key: 'task.manage', label: 'Assign and manage tasks' },
  { key: 'task.own', label: 'View and update own assigned tasks' },
  { key: 'department.manage', label: 'Manage departments' },
  { key: 'team.manage', label: 'Manage team' },
  { key: 'recruitment.manage', label: 'Create and manage job openings and applications' },
];

const ROLE_PERMISSIONS: Record<UserRole, string[]> = {
  SUPER_ADMIN: ['company.manage', 'workspace.admin', 'profile.view', 'plan.manage', 'order.manage', 'support.manage', 'industry.manage'],
  ADMIN: [
    'platform.manage',
    'company.manage',
    'users.manage',
    'workspace.admin',
    'workspace.hr',
    'workspace.employee',
    'profile.view',
    'leave.apply.other',
    'leave.manage',
    'leave.type.manage',
    'payroll.manage',
    'task.manage',
    'department.manage',
    'team.manage',
    'recruitment.manage',
    'premium.manage',
  ],
  HR: [
    'users.manage',
    'workspace.hr',
    'workspace.employee',
    'profile.view',
    'attendance.manage',
    'leave.apply',
    'leave.manage',
    'leave.type.manage',
    'payroll.manage',
    'recruitment.manage',
    'premium.manage',
  ],
  MANAGER: ['users.manage', 'workspace.employee', 'profile.view', 'leave.apply', 'payroll.own', 'task.manage', 'department.manage', 'team.manage'],
  SUPERVISOR: ['workspace.employee', 'profile.view', 'leave.apply', 'leave.manage', 'attendance.own', 'attendance.manage', 'team.manage'],
  EMPLOYEE: ['workspace.employee', 'profile.view', 'leave.apply', 'attendance.own', 'payroll.own', 'task.own'],
};

export function permissionsForRole(role: UserRole): Permission[] {
  const allowed = new Set(ROLE_PERMISSIONS[role] || ['profile.view']);
  return PERMISSIONS.filter((permission) => allowed.has(permission.key));
}

export function hasPermission(role: UserRole, key: string) {
  return (ROLE_PERMISSIONS[role] || []).includes(key);
}

export function assertAccess(role: UserRole, ...keys: string[]) {
  if (!keys.some((key) => hasPermission(role, key))) throw new ForbiddenException(ACCESS_DENIED);
}
