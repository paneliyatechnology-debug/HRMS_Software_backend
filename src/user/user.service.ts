import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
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
  address: string | null;
  avatarUrl: string | null;
  companyId: string | null;
  companyName: string | null;
  passwordHash: string;
  role: UserRole;
  status: UserStatus;
  createdAt: Date;
  updatedAt: Date;
}

const USER_SELECT = `SELECT u.id, u.firstName, u.lastName, u.email, u.phone, u.gender, u.address, u.avatarUrl, u.companyId, u.role, u.status, u.createdAt, u.updatedAt, c.name AS companyName
  FROM users u
  LEFT JOIN companies c ON c.id = u.companyId`;

const toUser = (row: UserRow): UserRecord => ({
  id: row.id,
  firstName: row.firstName,
  lastName: row.lastName,
  email: row.email,
  phone: row.phone,
  gender: row.gender ?? null,
  address: row.address ?? null,
  avatarUrl: row.avatarUrl ?? null,
  companyId: row.companyId,
  companyName: row.companyName ?? null,
  role: row.role,
  status: row.status,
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
        role ENUM('SUPER_ADMIN','ADMIN','HR','MANAGER','EMPLOYEE') NOT NULL DEFAULT 'EMPLOYEE',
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
      'ALTER TABLE users ADD COLUMN address VARCHAR(255) NULL AFTER gender',
      'ALTER TABLE users ADD COLUMN avatarUrl VARCHAR(500) NULL AFTER address',
    ]) {
      try {
        await db.query(statement);
      } catch (error: any) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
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

  async create(input: UserWriteInput): Promise<UserRecord> {
    const now = new Date();
    const id = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(input.password, 10);
    try {
      await db.query<ResultSetHeader>(
        `INSERT INTO users
          (id, firstName, lastName, email, phone, gender, address, avatarUrl, companyId, passwordHash, role, status, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.firstName.trim(),
          input.lastName.trim(),
          input.email.trim().toLowerCase(),
          input.phone?.trim() || null,
          input.gender || null,
          input.address?.trim() || null,
          input.avatarUrl || null,
          input.companyId || null,
          passwordHash,
          input.role || 'EMPLOYEE',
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
    return this.findOne(id);
  }

  async delete(id: string) {
    await db.query('DELETE FROM users WHERE id = ?', [id]);
  }

  async findPage(input: { companyId?: string; page: number; limit: number; search?: string; status?: string; excludeUserId?: string }) {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (input.companyId) {
      where.push('u.companyId = ?');
      params.push(input.companyId);
    }
    if (input.excludeUserId) {
      where.push('u.id <> ?');
      params.push(input.excludeUserId);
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

  async findAll(companyId?: string): Promise<UserRecord[]> {
    const [rows] = companyId
      ? await db.query<UserRow[]>(`${USER_SELECT} WHERE u.companyId = ? ORDER BY u.createdAt DESC`, [companyId])
      : await db.query<UserRow[]>(`${USER_SELECT} ORDER BY u.createdAt DESC`);
    return rows.map(toUser);
  }

  async findOne(id: string): Promise<UserRecord> {
    const [rows] = await db.query<UserRow[]>(`${USER_SELECT} WHERE u.id = ? LIMIT 1`, [id]);
    if (!rows[0]) throw new NotFoundException('User not found.');
    return toUser(rows[0]);
  }

  async login(email: string, password: string) {
    const [rows] = await db.query<UserRow[]>(
      'SELECT * FROM users WHERE email = ? LIMIT 1',
      [email.trim().toLowerCase()],
    );
    const row = rows[0];
    if (!row || row.status !== 'Active') {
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

  async logout(refreshToken?: string) {
    if (!refreshToken) return;
    await db.query('DELETE FROM refresh_tokens WHERE tokenHash = ?', [hashToken(refreshToken)]);
  }

  async createPasswordReset(email: string) {
    const [rows] = await db.query<UserRow[]>(
      'SELECT * FROM users WHERE email = ? LIMIT 1',
      [email.trim().toLowerCase()],
    );
    const row = rows[0];
    if (!row || row.status !== 'Active') {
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
