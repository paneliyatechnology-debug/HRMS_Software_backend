import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import type { MailService } from '../service/mail.service.js';
import { USER_ROLES, type UserRecord, type UserRole, type UserStatus, type UserWriteInput } from './user.model.js';
import {
  hashToken,
  newTokenId,
  readRefreshToken,
  signAccessToken,
  signRefreshToken,
} from './user.token.js';

interface UserRow extends RowDataPacket {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  gender: 'Male' | 'Female' | 'Other' | null;
  dateOfBirth: string | null;
  address: string | null;
  avatarUrl: string | null;
  photoChangeAllowed: number;
  companyId: string | null;
  companyName: string | null;
  passwordHash: string;
  role: UserRole;
  roles: string | null;
  status: UserStatus;
  customModules: string | null;
  customPermissions: string | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const USER_SELECT = `SELECT u.id, u.firstName, u.lastName, u.email, u.phone, u.gender, u.dateOfBirth, u.address, u.avatarUrl, u.photoChangeAllowed, u.companyId, u.role, u.roles, u.status, u.customModules, u.customPermissions, u.createdAt, u.updatedAt, c.name AS companyName
  FROM users u
  LEFT JOIN companies c ON c.id = u.companyId`;

const parseStringList = (raw: unknown): string[] | null => {
  if (raw == null || raw === '') return null;
  if (Array.isArray(raw)) return raw.map((item) => String(item).trim()).filter(Boolean);
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
    } catch {
      return null;
    }
  }
  return null;
};

const ROLE_PRIORITY: UserRole[] = ['SUPER_ADMIN', 'ADMIN', 'HR', 'MANAGER', 'SUPERVISOR', 'EMPLOYEE'];

export function pickPrimaryRole(roles: UserRole[]): UserRole {
  for (const r of ROLE_PRIORITY) {
    if (roles.includes(r)) return r;
  }
  return roles[0] || 'EMPLOYEE';
}

const parseRoles = (raw: unknown, fallback: UserRole): UserRole[] => {
  const parsed = parseStringList(raw);
  if (!parsed || !parsed.length) return [fallback];
  const valid = parsed.filter((r): r is UserRole => USER_ROLES.includes(r as UserRole));
  return valid.length ? Array.from(new Set(valid)) : [fallback];
};

const toUser = (row: UserRow): UserRecord => ({
  id: row.id,
  firstName: row.firstName,
  lastName: row.lastName,
  email: row.email,
  phone: row.phone,
  gender: row.gender ?? null,
  dateOfBirth: row.dateOfBirth ? String(row.dateOfBirth).slice(0, 10) : null,
  address: row.address ?? null,
  avatarUrl: row.avatarUrl ?? null,
  photoChangeAllowed: Boolean(row.photoChangeAllowed),
  companyId: row.companyId,
  companyName: row.companyName ?? null,
  role: row.role,
  roles: parseRoles(row.roles, row.role),
  status: row.status,
  customModules: parseStringList(row.customModules),
  customPermissions: parseStringList(row.customPermissions),
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

export function assertRole(role: string): UserRole {
  const normalized = role.trim().toUpperCase().replace(/\s+/g, '_');
  if (!USER_ROLES.includes(normalized as UserRole)) {
    throw new Error(`Role must be one of: ${USER_ROLES.join(', ')}`);
  }
  return normalized as UserRole;
}

@Injectable()
export class UserService {
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(36) NOT NULL,
        firstName VARCHAR(80) NOT NULL,
        lastName VARCHAR(80) NOT NULL,
        email VARCHAR(160) NOT NULL,
        phone VARCHAR(20) NULL,
        passwordHash VARCHAR(255) NOT NULL,
        role ENUM('SUPER_ADMIN','ADMIN','HR','MANAGER','SUPERVISOR','EMPLOYEE') NOT NULL DEFAULT 'EMPLOYEE',
        status ENUM('Active','Inactive') NOT NULL DEFAULT 'Active',
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_users_email (email)
      )
    `);
    try {
      await db.query('ALTER TABLE users ADD COLUMN companyId VARCHAR(36) NULL AFTER phone');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
    for (const statement of [
      'ALTER TABLE users ADD COLUMN gender VARCHAR(20) NULL AFTER phone',
      'ALTER TABLE users ADD COLUMN dateOfBirth VARCHAR(20) NULL AFTER gender',
      'ALTER TABLE users ADD COLUMN address VARCHAR(255) NULL AFTER dateOfBirth',
      'ALTER TABLE users ADD COLUMN avatarUrl VARCHAR(500) NULL AFTER address',
      'ALTER TABLE users ADD COLUMN faceDescriptor TEXT NULL AFTER avatarUrl',
      'ALTER TABLE users ADD COLUMN faceEmbeddingEncrypted LONGTEXT NULL AFTER faceDescriptor',
      'ALTER TABLE users ADD COLUMN faceEmbeddingVersion VARCHAR(40) NULL AFTER faceEmbeddingEncrypted',
      'ALTER TABLE users ADD COLUMN photoChangeAllowed TINYINT NOT NULL DEFAULT 0 AFTER faceEmbeddingVersion',
      'ALTER TABLE users ADD COLUMN roles TEXT NULL AFTER role',
      'ALTER TABLE users ADD COLUMN customModules TEXT NULL AFTER status',
      'ALTER TABLE users ADD COLUMN customPermissions TEXT NULL AFTER customModules',
      'ALTER TABLE users ADD COLUMN deletedAt DATETIME NULL AFTER customPermissions',
    ]) {
      try {
        await db.query(statement);
      } catch (error: any) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
    await db.query(
      "ALTER TABLE users MODIFY role ENUM('SUPER_ADMIN','ADMIN','HR','MANAGER','SUPERVISOR','EMPLOYEE') NOT NULL DEFAULT 'EMPLOYEE'",
    );
    try {
      await db.query('CREATE INDEX idx_users_company ON users (companyId)');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_KEYNAME') throw error;
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS refresh_tokens (
        id VARCHAR(64) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        tokenHash CHAR(64) NOT NULL,
        expiresAt DATETIME NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_refresh_hash (tokenHash)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS profile_photo_requests (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        status ENUM('Pending','Approved','Rejected','Used') NOT NULL DEFAULT 'Pending',
        createdAt DATETIME NOT NULL,
        reviewedAt DATETIME NULL,
        reviewerId VARCHAR(36) NULL,
        PRIMARY KEY (id),
        KEY idx_photo_requests_company (companyId, status)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS password_resets (
        id VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        tokenHash CHAR(64) NOT NULL,
        expiresAt DATETIME NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_reset_hash (tokenHash)
      )
    `);
  }

  async ensureSuperAdmin(mail?: MailService) {
    const email = (process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
    if (!email) return;
    const [existing] = await db.query<RowDataPacket[]>(
      'SELECT id FROM users WHERE email = ? OR role = ? LIMIT 1',
      [email, 'SUPER_ADMIN'],
    );
    if (existing.length > 0) return;
    const firstName = (process.env.SUPER_ADMIN_FIRST_NAME || 'Super').trim();
    const lastName = (process.env.SUPER_ADMIN_LAST_NAME || 'Admin').trim();
    const password = (process.env.SUPER_ADMIN_PASSWORD || '').trim() || `Hrms@${randomBytes(4).toString('hex')}1A`;
    const now = new Date();
    const id = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(password, 10);
    await db.query(
      `INSERT INTO users (id, firstName, lastName, email, passwordHash, role, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, 'SUPER_ADMIN', 'Active', ?, ?)`,
      [id, firstName, lastName, email, passwordHash, now, now],
    );
    console.log(`Seeded SUPER_ADMIN account: ${email}`);
    if (mail) {
      try {
        await mail.sendUserLogin(email, `${firstName} ${lastName}`.trim(), 'SUPER_ADMIN', 'Enterprise HRMS', password);
        console.log(`Sent SUPER_ADMIN credentials email to: ${email}`);
      } catch (err) {
        console.warn('Could not email SUPER_ADMIN credentials:', err);
      }
    }
  }

  async create(input: UserWriteInput): Promise<UserRecord> {
    await this.assertUniqueFaceDescriptor(input.companyId || null, input.faceDescriptor);
    const now = new Date();
    const id = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(input.password, 10);
    const rolesList: UserRole[] = input.roles?.length
      ? Array.from(new Set(input.roles))
      : [input.role || 'EMPLOYEE'];
    const primaryRole = pickPrimaryRole(rolesList);
    try {
      await db.query<ResultSetHeader>(
        `INSERT INTO users
          (id, firstName, lastName, email, phone, gender, dateOfBirth, address, avatarUrl, companyId, passwordHash, role, roles, status, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.firstName.trim(),
          input.lastName.trim(),
          input.email.trim().toLowerCase(),
          input.phone?.trim() || null,
          input.gender || null,
          input.dateOfBirth || null,
          input.address?.trim() || null,
          input.avatarUrl || null,
          input.companyId || null,
          passwordHash,
          primaryRole,
          JSON.stringify(rolesList),
          input.status || 'Active',
          now,
          now,
        ],
      );
    } catch (error: any) {
      if (error?.code === 'ER_DUP_ENTRY') {
        throw new ConflictException('A user with this email already exists.');
      }
      throw error;
    }
    if (input.faceDescriptor?.length) {
      await db.query('UPDATE users SET faceDescriptor = ? WHERE id = ?', [JSON.stringify(input.faceDescriptor), id]);
    }
    return this.findOne(id);
  }

  async delete(id: string) {
    await db.query('DELETE FROM users WHERE id = ?', [id]);
  }

  async update(
    id: string,
    input: {
      firstName?: string;
      lastName?: string;
      email?: string;
      phone?: string | null;
      gender?: 'Male' | 'Female' | 'Other' | null;
      dateOfBirth?: string | null;
      address?: string | null;
      role?: UserRole;
      roles?: UserRole[];
      status?: UserStatus;
    },
  ) {
    const current = await this.findOne(id);
    const email = input.email?.trim().toLowerCase();
    if (email && email !== current.email) {
      const [rows] = await db.query<RowDataPacket[]>('SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1', [email, id]);
      if (rows[0]) throw new ConflictException('A user with this email already exists.');
    }
    const nextRoles: UserRole[] = input.roles?.length
      ? Array.from(new Set(input.roles))
      : input.role
        ? [input.role]
        : (current.roles?.length ? current.roles : [current.role]);
    const nextPrimaryRole = pickPrimaryRole(nextRoles);
    const next = {
      firstName: input.firstName?.trim() || current.firstName,
      lastName: input.lastName?.trim() || current.lastName,
      email: email || current.email,
      phone: input.phone === undefined ? current.phone : input.phone,
      gender: input.gender === undefined ? current.gender : input.gender,
      dateOfBirth: input.dateOfBirth === undefined ? current.dateOfBirth : input.dateOfBirth,
      address: input.address === undefined ? current.address : input.address,
      role: nextPrimaryRole,
      roles: nextRoles,
      status: input.status || current.status,
    };
    await db.query(
      `UPDATE users
       SET firstName = ?, lastName = ?, email = ?, phone = ?, gender = ?, dateOfBirth = ?, address = ?, role = ?, roles = ?, status = ?, updatedAt = ?
       WHERE id = ?`,
      [next.firstName, next.lastName, next.email, next.phone, next.gender, next.dateOfBirth, next.address, next.role, JSON.stringify(next.roles), next.status, new Date(), id],
    );
    const prevRolesKey = JSON.stringify(current.roles || [current.role]);
    const nextRolesKey = JSON.stringify(next.roles);
    if (next.role !== current.role || prevRolesKey !== nextRolesKey || next.status === 'Inactive') {
      await db.query('DELETE FROM refresh_tokens WHERE userId = ?', [id]);
    }
    return this.findOne(id);
  }

  async updateAccess(
    id: string,
    input: { customModules?: string[] | null; customPermissions?: string[] | null },
  ) {
    const current = await this.findOne(id);
    const nextModules =
      input.customModules === undefined
        ? current.customModules ?? null
        : input.customModules === null
          ? null
          : Array.from(new Set(input.customModules.map((m) => String(m).trim()).filter(Boolean)));
    const nextPermissions =
      input.customPermissions === undefined
        ? current.customPermissions ?? null
        : input.customPermissions === null
          ? null
          : Array.from(new Set(input.customPermissions.map((p) => String(p).trim()).filter(Boolean)));

    await db.query(
      'UPDATE users SET customModules = ?, customPermissions = ?, updatedAt = ? WHERE id = ?',
      [
        nextModules ? JSON.stringify(nextModules) : null,
        nextPermissions ? JSON.stringify(nextPermissions) : null,
        new Date(),
        id,
      ],
    );
    return this.findOne(id);
  }

  private unitFaceVector(values: number[]): number[] {
    let norm = 0;
    for (let i = 0; i < values.length; i += 1) {
      norm += values[i] * values[i];
    }
    const scale = Math.sqrt(norm);
    return scale > 0 ? values.map((v) => v / scale) : values;
  }

  private faceVectorDistance(left: number[], right: number[]): number {
    if (!left.length || left.length !== right.length) return Number.POSITIVE_INFINITY;
    const a = this.unitFaceVector(left);
    const b = this.unitFaceVector(right);
    let sum = 0;
    for (let i = 0; i < a.length; i += 1) {
      const diff = a[i] - b[i];
      sum += diff * diff;
    }
    return Math.sqrt(sum);
  }

  private parseStoredDescriptors(raw: unknown): number[][] {
    if (!raw) return [];
    let parsed: unknown = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return [];
      }
    }
    if (!Array.isArray(parsed) || parsed.length === 0) return [];
    if (typeof parsed[0] === 'number') {
      return [(parsed as number[]).map(Number)];
    }
    if (Array.isArray(parsed[0])) {
      return (parsed as unknown[])
        .filter((item): item is number[] => Array.isArray(item) && item.length > 0 && typeof item[0] === 'number')
        .map((item) => item.map(Number));
    }
    return [];
  }

  private async assertUniqueFaceDescriptor(
    companyId: string | null | undefined,
    faceDescriptor?: number[] | null,
    excludeUserId?: string,
  ): Promise<void> {
    if (!companyId || !faceDescriptor?.length) return;
    const sql = excludeUserId
      ? "SELECT id, faceDescriptor FROM users WHERE companyId = ? AND id <> ? AND deletedAt IS NULL AND faceDescriptor IS NOT NULL AND faceDescriptor <> ''"
      : "SELECT id, faceDescriptor FROM users WHERE companyId = ? AND deletedAt IS NULL AND faceDescriptor IS NOT NULL AND faceDescriptor <> ''";
    const params = excludeUserId ? [companyId, excludeUserId] : [companyId];
    const [rows] = await db.query<RowDataPacket[]>(sql, params);
    const candidate = faceDescriptor.map(Number);
    for (const row of rows) {
      const storedList = this.parseStoredDescriptors(row.faceDescriptor);
      for (const stored of storedList) {
        if (this.faceVectorDistance(candidate, stored) <= 0.42) {
          throw new ConflictException(
            'This face is already registered to another user. Each user must have a unique profile photo.',
          );
        }
      }
    }
  }

  async setAvatar(id: string, avatarUrl: string, faceDescriptor?: number[] | null) {
    const current = await this.findOne(id);
    const limited = current.role === 'EMPLOYEE' || current.role === 'HR' || current.role === 'MANAGER';
    if (limited && current.avatarUrl && !current.photoChangeAllowed) {
      throw new ForbiddenException('Profile photo is already saved. Ask an admin to approve one new upload.');
    }
    if (limited && !faceDescriptor?.length) {
      throw new BadRequestException('A clear face is required in the profile photo.');
    }
    await this.assertUniqueFaceDescriptor(current.companyId, faceDescriptor, id);
    const now = new Date();
    const [result] = faceDescriptor?.length
      ? await db.query<ResultSetHeader>(
        'UPDATE users SET avatarUrl = ?, faceDescriptor = ?, photoChangeAllowed = 0, updatedAt = ? WHERE id = ? AND deletedAt IS NULL',
        [avatarUrl, JSON.stringify(faceDescriptor), now, id],
      )
      : await db.query<ResultSetHeader>(
        'UPDATE users SET avatarUrl = ?, photoChangeAllowed = 0, updatedAt = ? WHERE id = ? AND deletedAt IS NULL',
        [avatarUrl, now, id],
      );
    if (!result.affectedRows) throw new NotFoundException('User not found.');
    if (limited) {
      await db.query(
        `UPDATE profile_photo_requests SET status = 'Used', reviewedAt = ? WHERE userId = ? AND status = 'Approved'`,
        [now, id],
      );
    }
    return this.findOne(id);
  }

  async setEmployeeAvatar(id: string, avatarUrl: string, faceDescriptor?: number[] | null) {
    const current = await this.findOne(id);
    await this.assertUniqueFaceDescriptor(current.companyId, faceDescriptor, id);
    const now = new Date();
    const [result] = faceDescriptor?.length
      ? await db.query<ResultSetHeader>(
        'UPDATE users SET avatarUrl = ?, faceDescriptor = ?, photoChangeAllowed = 0, updatedAt = ? WHERE id = ? AND deletedAt IS NULL',
        [avatarUrl, JSON.stringify(faceDescriptor), now, id],
      )
      : await db.query<ResultSetHeader>(
        'UPDATE users SET avatarUrl = ?, photoChangeAllowed = 0, updatedAt = ? WHERE id = ? AND deletedAt IS NULL',
        [avatarUrl, now, id],
      );
    if (!result.affectedRows) throw new NotFoundException('User not found.');
    await db.query(
      `UPDATE profile_photo_requests SET status = 'Used', reviewedAt = ? WHERE userId = ? AND status IN ('Pending', 'Approved')`,
      [now, id],
    );
    return this.findOne(id);
  }

  async requestPhotoChange(user: UserRecord) {
    if (user.role !== 'EMPLOYEE' && user.role !== 'HR' && user.role !== 'MANAGER') {
      throw new BadRequestException('Only an employee, HR, or manager needs approval to change a profile photo.');
    }
    if (!user.companyId) throw new BadRequestException('Your account is not linked to a company.');
    if (!user.avatarUrl) throw new BadRequestException('Upload your first profile photo. Approval is only needed to change it.');
    if (user.photoChangeAllowed) return { message: 'You already have permission to upload one new profile photo.', status: 'Approved' };
    const [pending] = await db.query<RowDataPacket[]>(
      `SELECT id FROM profile_photo_requests WHERE userId = ? AND status = 'Pending' LIMIT 1`,
      [user.id],
    );
    if (pending[0]) return { message: 'Your photo change request is waiting for admin approval.', status: 'Pending' };
    await db.query(
      'INSERT INTO profile_photo_requests (id, companyId, userId, status, createdAt) VALUES (?, ?, ?, ?, ?)',
      [crypto.randomUUID(), user.companyId, user.id, 'Pending', new Date()],
    );
    return { message: 'Photo change request sent to admin.', status: 'Pending' };
  }

  async photoRequestStatus(userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT status FROM profile_photo_requests WHERE userId = ? ORDER BY createdAt DESC LIMIT 1`,
      [userId],
    );
    return rows[0] ? String(rows[0].status) : null;
  }

  async photoAccess(user: UserRecord) {
    const limited = user.role === 'EMPLOYEE' || user.role === 'HR' || user.role === 'MANAGER';
    const requestStatus = await this.photoRequestStatus(user.id);
    let allowed = Boolean(user.photoChangeAllowed);
    if (limited && user.avatarUrl && !allowed && requestStatus === 'Approved') {
      await db.query('UPDATE users SET photoChangeAllowed = 1, updatedAt = ? WHERE id = ?', [new Date(), user.id]);
      allowed = true;
    }
    const canUpload = !limited || !user.avatarUrl || allowed;
    return {
      canUpload,
      locked: limited && Boolean(user.avatarUrl) && !allowed,
      requestStatus,
    };
  }

  async listPhotoRequests(companyId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT r.id, r.userId, r.status, r.createdAt,
        TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
        u.role, u.email
       FROM profile_photo_requests r
       JOIN users u ON u.id = r.userId
       WHERE r.companyId = ? AND r.status = 'Pending' AND u.deletedAt IS NULL
       ORDER BY r.createdAt ASC`,
      [companyId],
    );
    return rows.map((row) => ({
      id: String(row.id),
      userId: String(row.userId),
      userName: String(row.userName || '').trim(),
      role: String(row.role),
      email: String(row.email),
      status: String(row.status),
      createdAt: new Date(row.createdAt).toISOString(),
    }));
  }

  async reviewPhotoRequest(companyId: string, requestId: string, reviewerId: string, approve: boolean) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, userId, status FROM profile_photo_requests WHERE id = ? AND companyId = ? LIMIT 1`,
      [requestId, companyId],
    );
    const request = rows[0];
    if (!request || request.status !== 'Pending') throw new NotFoundException('Photo request was not found.');
    const now = new Date();
    await db.query(
      'UPDATE profile_photo_requests SET status = ?, reviewedAt = ?, reviewerId = ? WHERE id = ?',
      [approve ? 'Approved' : 'Rejected', now, reviewerId, requestId],
    );
    if (approve) {
      await db.query('UPDATE users SET photoChangeAllowed = 1, updatedAt = ? WHERE id = ?', [now, request.userId]);
    }
    return { message: approve ? 'One profile photo upload is now allowed.' : 'Photo change request rejected.' };
  }

  async companyFaceProfiles(companyId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, firstName, lastName, avatarUrl, role, faceDescriptor
       FROM users
       WHERE companyId = ? AND deletedAt IS NULL AND status = 'Active'
         AND role IN ('EMPLOYEE', 'HR', 'MANAGER', 'SUPERVISOR')
         AND avatarUrl IS NOT NULL AND avatarUrl <> ''
         AND faceDescriptor IS NOT NULL AND faceDescriptor <> ''`,
      [companyId],
    );
    const people: Array<{ id: string; firstName: string; lastName: string; avatarUrl: string | null; role: string; face: number[]; faces?: number[][] }> = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(String(row.faceDescriptor));
        if (!Array.isArray(parsed) || !parsed.length) continue;
        let faces: number[][] = [];
        if (Array.isArray(parsed[0])) {
          faces = parsed
            .filter((item) => Array.isArray(item) && item.length >= 64)
            .map((item) => item.map((value: unknown) => Number(value)))
            .filter((vec) => !vec.some((value: number) => !Number.isFinite(value)));
        } else if (parsed.length >= 64) {
          const vec = parsed.map((value: unknown) => Number(value));
          if (!vec.some((value: number) => !Number.isFinite(value))) faces = [vec];
        }
        if (!faces.length) continue;
        people.push({
          id: String(row.id),
          firstName: String(row.firstName || ''),
          lastName: String(row.lastName || ''),
          avatarUrl: row.avatarUrl ? String(row.avatarUrl) : null,
          role: String(row.role),
          face: faces[0],
          faces,
        });
      } catch {
        continue;
      }
    }
    return people;
  }

  async faceDescriptor(id: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT faceDescriptor FROM users WHERE id = ? AND deletedAt IS NULL LIMIT 1',
      [id],
    );
    const raw = rows[0]?.faceDescriptor;
    if (!raw) return null;
    try {
      const parsed = JSON.parse(String(raw));
      if (!Array.isArray(parsed) || parsed.length < 64) return null;
      return parsed.map((value) => Number(value));
    } catch {
      return null;
    }
  }

  async saveEncryptedFaceEmbedding(userId: string, companyId: string | null, encrypted: string, version: string) {
    await db.query(
      'UPDATE users SET faceEmbeddingEncrypted = ?, faceEmbeddingVersion = ?, updatedAt = ? WHERE id = ? AND (? IS NULL OR companyId = ?) AND deletedAt IS NULL',
      [encrypted, version, new Date(), userId, companyId, companyId],
    );
  }

  async deleteFaceBiometrics(userId: string, companyId: string | null) {
    await db.query(
      'UPDATE users SET faceEmbeddingEncrypted = NULL, faceEmbeddingVersion = NULL, faceDescriptor = NULL, updatedAt = ? WHERE id = ? AND (? IS NULL OR companyId = ?) AND deletedAt IS NULL',
      [new Date(), userId, companyId, companyId],
    );
    return { deleted: true };
  }

  async getFaceBiometricStatus(userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT faceEmbeddingEncrypted, faceEmbeddingVersion, faceDescriptor FROM users WHERE id = ? AND deletedAt IS NULL LIMIT 1',
      [userId],
    );
    const row = rows[0];
    if (!row) return { enrolled: false, embeddingVersion: null, needsReenrollment: false };
    const hasNew = Boolean(row.faceEmbeddingEncrypted && row.faceEmbeddingVersion === 'sface-2021dec-v1');
    const hasLegacy = Boolean(row.faceDescriptor);
    return {
      enrolled: hasNew,
      embeddingVersion: row.faceEmbeddingVersion ? String(row.faceEmbeddingVersion) : null,
      needsReenrollment: !hasNew && hasLegacy,
    };
  }

  async companyEncryptedFaceProfiles(companyId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, firstName, lastName, avatarUrl, role, faceEmbeddingEncrypted, faceEmbeddingVersion
       FROM users
       WHERE companyId = ? AND deletedAt IS NULL AND status = 'Active'
         AND role IN ('EMPLOYEE', 'HR', 'MANAGER', 'SUPERVISOR')
         AND faceEmbeddingEncrypted IS NOT NULL AND faceEmbeddingEncrypted <> ''
         AND faceEmbeddingVersion = 'sface-2021dec-v1'`,
      [companyId],
    );
    return rows.map((row) => ({
      id: String(row.id),
      firstName: String(row.firstName || ''),
      lastName: String(row.lastName || ''),
      avatarUrl: row.avatarUrl ? String(row.avatarUrl) : null,
      role: String(row.role),
      encryptedEmbeddings: String(row.faceEmbeddingEncrypted),
    }));
  }

  async employeesNeedingAvatarFaceBackfill(companyId: string, employeeId?: string) {
    const sql = employeeId
      ? `SELECT id, avatarUrl
         FROM users
         WHERE companyId = ? AND id = ? AND deletedAt IS NULL AND status = 'Active'
           AND role IN ('EMPLOYEE', 'HR', 'MANAGER', 'SUPERVISOR')
           AND avatarUrl IS NOT NULL AND avatarUrl <> ''
           AND (faceEmbeddingEncrypted IS NULL OR faceEmbeddingEncrypted = '' OR faceEmbeddingVersion <> 'sface-2021dec-v1')`
      : `SELECT id, avatarUrl
         FROM users
         WHERE companyId = ? AND deletedAt IS NULL AND status = 'Active'
           AND role IN ('EMPLOYEE', 'HR', 'MANAGER', 'SUPERVISOR')
           AND avatarUrl IS NOT NULL AND avatarUrl <> ''
           AND (faceEmbeddingEncrypted IS NULL OR faceEmbeddingEncrypted = '' OR faceEmbeddingVersion <> 'sface-2021dec-v1')`;
    const params = employeeId ? [companyId, employeeId] : [companyId];
    const [rows] = await db.query<RowDataPacket[]>(sql, params);
    return rows.map((row) => ({
      id: String(row.id),
      avatarUrl: String(row.avatarUrl),
    }));
  }

  async softDelete(id: string) {
    const now = new Date();
    const [result] = await db.query<ResultSetHeader>(
      `UPDATE users SET status = 'Inactive', deletedAt = ?, updatedAt = ? WHERE id = ? AND deletedAt IS NULL`,
      [now, now, id],
    );
    if (!result.affectedRows) throw new NotFoundException('User not found.');
    await db.query('DELETE FROM refresh_tokens WHERE userId = ?', [id]);
    await db.query('DELETE FROM password_resets WHERE userId = ?', [id]);
  }

  async findPage(input: { companyId?: string; page: number; limit: number; search?: string; status?: string; excludeUserId?: string; excludeRoles?: string[] }) {
      const where: string[] = ['u.deletedAt IS NULL'];
      const params: Array<string | number> = [];
      if (input.companyId) {
        where.push('u.companyId = ?');
        params.push(input.companyId);
      }
      if (input.excludeUserId) {
        where.push('u.id <> ?');
        params.push(input.excludeUserId);
      }
      if (Array.isArray(input.excludeRoles) && input.excludeRoles.length > 0) {
        where.push(`u.role NOT IN (${input.excludeRoles.map(() => '?').join(', ')})`);
        params.push(...input.excludeRoles);
      }
      if (input.status === 'Active' || input.status === 'Inactive') {
        where.push('u.status = ?');
        params.push(input.status);
      }
      const search = input.search?.trim();
      if (search) {
        where.push('(u.firstName LIKE ? OR u.lastName LIKE ? OR CONCAT(u.firstName, " ", u.lastName) LIKE ? OR u.email LIKE ? OR IFNULL(u.phone, "") LIKE ?)');
        const like = `%${search}%`;
        params.push(like, like, like, like, like);
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const [countRows] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM users u ${clause}`, params);
      const total = Number(countRows[0]?.total || 0);
      const offset = (input.page - 1) * input.limit;
      const [rows] = await db.query<UserRow[]>(
        `${USER_SELECT} ${clause} ORDER BY u.createdAt DESC LIMIT ? OFFSET ?`,
        [...params, input.limit, offset],
      );
      return {
        data: rows.map(toUser),
        page: input.page,
        limit: input.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / input.limit)),
      };
    }

  async findAll(companyId ?: string): Promise < UserRecord[] > {
      const [rows] = companyId
        ? await db.query<UserRow[]>(`${USER_SELECT} WHERE u.companyId = ? AND u.deletedAt IS NULL ORDER BY u.createdAt DESC`, [companyId])
        : await db.query<UserRow[]>(`${USER_SELECT} WHERE u.deletedAt IS NULL ORDER BY u.createdAt DESC`);
      return rows.map(toUser);
    }

  async findOne(id: string): Promise < UserRecord > {
      const [rows] = await db.query<UserRow[]>(`${USER_SELECT} WHERE u.id = ? AND u.deletedAt IS NULL LIMIT 1`, [id]);
      if(!rows[0]) throw new NotFoundException('User not found.');
      return toUser(rows[0]);
    }

  async login(email: string, password: string) {
      const [rows] = await db.query<UserRow[]>(
        'SELECT * FROM users WHERE email = ? LIMIT 1',
        [email.trim().toLowerCase()],
      );
      const row = rows[0];
      if (!row || row.deletedAt || row.status !== 'Active') {
        throw new UnauthorizedException('Email or password is incorrect.');
      }
      const matches = await bcrypt.compare(password, row.passwordHash);
      if (!matches) throw new UnauthorizedException('Email or password is incorrect.');

      const user = toUser(row);
      const refreshId = newTokenId();
      const accessToken = signAccessToken(user.id, user.role);
      const refreshToken = signRefreshToken(user.id, refreshId);
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      await db.query(
        'INSERT INTO refresh_tokens (id, userId, tokenHash, expiresAt, createdAt) VALUES (?, ?, ?, ?, ?)',
        [refreshId, user.id, hashToken(refreshToken), expiresAt, new Date()],
      );
      return { user, accessToken, refreshToken };
    }

  async refresh(refreshToken: string) {
      const payload = readRefreshToken(refreshToken);
      if (!payload) throw new UnauthorizedException('Refresh token expired. Please login again.');

      const [saved] = await db.query<RowDataPacket[]>(
        'SELECT id, userId, expiresAt FROM refresh_tokens WHERE id = ? AND tokenHash = ? LIMIT 1',
        [payload.jti, hashToken(refreshToken)],
      );
      if (!saved[0] || new Date(saved[0].expiresAt).getTime() <= Date.now()) {
        throw new UnauthorizedException('Refresh token expired. Please login again.');
      }

      const user = await this.findOne(String(saved[0].userId));
      if (user.status !== 'Active') throw new UnauthorizedException('This account is inactive.');
      return { user, accessToken: signAccessToken(user.id, user.role) };
    }

  async logout(refreshToken ?: string) {
      if (!refreshToken) return;
      await db.query('DELETE FROM refresh_tokens WHERE tokenHash = ?', [hashToken(refreshToken)]);
    }

  async createPasswordReset(email: string) {
      const [rows] = await db.query<UserRow[]>(
        'SELECT * FROM users WHERE email = ? LIMIT 1',
        [email.trim().toLowerCase()],
      );
      const row = rows[0];
      if (!row || row.deletedAt || row.status !== 'Active') {
        throw new NotFoundException('No active account was found for this email.');
      }

      const token = randomBytes(32).toString('hex');
      const id = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
      await db.query('DELETE FROM password_resets WHERE userId = ?', [row.id]);
      await db.query(
        'INSERT INTO password_resets (id, userId, tokenHash, expiresAt, createdAt) VALUES (?, ?, ?, ?, ?)',
        [id, row.id, hashToken(token), expiresAt, new Date()],
      );
      return { id, user: toUser(row), token };
    }

  async deletePasswordReset(id: string) {
      await db.query('DELETE FROM password_resets WHERE id = ?', [id]);
    }

  async resetPassword(token: string, password: string) {
      const [saved] = await db.query<RowDataPacket[]>(
        'SELECT id, userId, expiresAt FROM password_resets WHERE tokenHash = ? LIMIT 1',
        [hashToken(token)],
      );
      const row = saved[0];
      if (!row || new Date(row.expiresAt).getTime() <= Date.now()) {
        throw new BadRequestException('This reset link is invalid or has expired.');
      }

      const user = await this.findOne(String(row.userId));
      if (user.status !== 'Active') throw new BadRequestException('This account is inactive.');

      const passwordHash = await bcrypt.hash(password, 10);
      await db.query('UPDATE users SET passwordHash = ?, updatedAt = ? WHERE id = ?', [passwordHash, new Date(), user.id]);
      await db.query('DELETE FROM password_resets WHERE userId = ?', [user.id]);
      await db.query('DELETE FROM refresh_tokens WHERE userId = ?', [user.id]);
    }
  }
