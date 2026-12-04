export const USER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'HR', 'MANAGER', 'SUPERVISOR', 'EMPLOYEE'] as const;

export type UserRole = (typeof USER_ROLES)[number];

export type UserStatus = 'Active' | 'Inactive';

export interface UserRecord {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  gender: 'Male' | 'Female' | 'Other' | null;
  dateOfBirth: string | null;
  address: string | null;
  avatarUrl: string | null;
  photoChangeAllowed: boolean;
  companyId: string | null;
  companyName: string | null;
  role: UserRole;
  roles?: UserRole[];
  status: UserStatus;
  customModules?: string[] | null;
  customPermissions?: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserWriteInput {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  gender?: 'Male' | 'Female' | 'Other' | null;
  dateOfBirth?: string | null;
  address?: string | null;
  avatarUrl?: string | null;
  faceDescriptor?: number[] | null;
  companyId?: string | null;
  password: string;
  role?: UserRole;
  roles?: UserRole[];
  status?: UserStatus;
}
