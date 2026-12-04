import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { db } from '../config/database.js';
import { MailService } from '../service/mail.service.js';
import { UserService } from '../user/user.service.js';
import type { CompanyRecord, CompanyRegisterInput, CompanyStatus } from './company.model.js';
import { parseModules, requireActiveIndustry } from '../industry/industry.service.js';

interface CompanyRow extends RowDataPacket {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  gstNumber: string | null;
  industrySector: string | null;
  industryId: string | null;
  industryModules: string | null;
  state: string | null;
  city: string | null;
  address: string | null;
  status: CompanyStatus;
  createdAt: Date;
  updatedAt: Date;
}

const toCompany = (row: CompanyRow): CompanyRecord => ({
  id: row.id,
  name: row.name,
  email: row.email,
  phone: row.phone,
  gstNumber: row.gstNumber ?? null,
  industrySector: row.industrySector ?? null,
  industryId: row.industryId ?? null,
  industry: row.industryId
    ? {
        code: row.industryId,
        name: row.industrySector || row.industryId,
        layout: row.industryId,
        modules: parseModules(row.industryModules),
      }
    : null,
  state: row.state ?? null,
  city: row.city ?? null,
  address: row.address ?? null,
  status: row.status,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

@Injectable()
export class CompanyService {
  constructor(
    private readonly users: UserService,
    private readonly mail: MailService,
  ) {}

  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS companies (
        id VARCHAR(36) NOT NULL,
        name VARCHAR(160) NOT NULL,
        email VARCHAR(160) NOT NULL,
        phone VARCHAR(20) NULL,
        status ENUM('Active','Inactive') NOT NULL DEFAULT 'Active',
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_companies_email (email)
      )
    `);
    const columns = [
      'ADD COLUMN gstNumber VARCHAR(20) NULL AFTER phone',
      'ADD COLUMN industrySector VARCHAR(120) NULL AFTER gstNumber',
      'ADD COLUMN industryId VARCHAR(40) NULL AFTER industrySector',
      'ADD COLUMN state VARCHAR(80) NULL AFTER industrySector',
      'ADD COLUMN city VARCHAR(80) NULL AFTER state',
      'ADD COLUMN address VARCHAR(255) NULL AFTER city',
      'ADD COLUMN officeLatitude DECIMAL(10,7) NULL AFTER address',
      'ADD COLUMN officeLongitude DECIMAL(10,7) NULL AFTER officeLatitude',
      'ADD COLUMN geofenceRadiusMeters INT NOT NULL DEFAULT 500 AFTER officeLongitude',
      'ADD COLUMN geofenceEnabled TINYINT(1) NOT NULL DEFAULT 1 AFTER geofenceRadiusMeters',
    ];
    for (const column of columns) {
      try {
        await db.query(`ALTER TABLE companies ${column}`);
      } catch (error: any) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
    try {
      await db.query("ALTER TABLE companies MODIFY COLUMN status ENUM('Active','Inactive','Pending','Rejected') NOT NULL DEFAULT 'Active'");
    } catch {
      // Ignore if already updated
    }
  }

  async register(input: CompanyRegisterInput) {
    const now = new Date();
    const companyId = randomUUID();
    const email = input.email.trim().toLowerCase();
    const password = this.createPassword();

    const industry = await requireActiveIndustry(String(input.industrySector || ''));
    try {
      await db.query<ResultSetHeader>(
        `INSERT INTO companies
          (id, name, email, phone, gstNumber, industrySector, industryId, state, city, address, status, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
        [
          companyId,
          input.companyName.trim(),
          email,
          input.phone?.trim() || null,
          input.gstNumber?.trim() || null,
          industry.name,
          industry.code,
          input.state?.trim() || null,
          input.city?.trim() || null,
          input.address?.trim() || null,
          now,
          now,
        ],
      );
    } catch (error: any) {
      if (error?.code === 'ER_DUP_ENTRY') {
        throw new ConflictException('A company with this email is already registered.');
      }
      throw error;
    }

    let admin;
    try {
      admin = await this.users.create({
        firstName: input.firstName,
        lastName: input.lastName,
        email,
        phone: input.phone,
        companyId,
        password,
        role: 'ADMIN',
        status: 'Inactive',
      });
    } catch (error) {
      await db.query('DELETE FROM companies WHERE id = ?', [companyId]);
      throw error;
    }

    const company = await this.findOne(companyId);
    return {
      message: 'Company registration submitted and is pending Super Admin approval.',
      company,
      admin,
    };
  }

  async findPage(input: { page: number; limit: number; search?: string; status?: string }) {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (input.status === 'Active' || input.status === 'Inactive' || input.status === 'Pending' || input.status === 'Rejected') {
      where.push('c.status = ?');
      params.push(input.status);
    }
    const search = input.search?.trim();
    if (search) {
      where.push('(c.name LIKE ? OR c.email LIKE ? OR IFNULL(c.phone, "") LIKE ? OR IFNULL(c.city, "") LIKE ?)');
      const like = `%${search}%`;
      params.push(like, like, like, like);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [countRows] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM companies c ${clause}`, params);
    const total = Number(countRows[0]?.total || 0);
    const offset = (input.page - 1) * input.limit;
    const [rows] = await db.query<CompanyRow[]>(
      `SELECT c.*, i.modules AS industryModules
       FROM companies c
       LEFT JOIN industries i ON i.code = c.industryId
       ${clause}
       ORDER BY c.createdAt DESC LIMIT ? OFFSET ?`,
      [...params, input.limit, offset],
    );
    return {
      data: rows.map(toCompany),
      page: input.page,
      limit: input.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / input.limit)),
    };
  }

  async findOne(id: string): Promise<CompanyRecord> {
    const [rows] = await db.query<CompanyRow[]>(
      `SELECT c.*, i.modules AS industryModules
       FROM companies c
       LEFT JOIN industries i ON i.code = c.industryId
       WHERE c.id = ? LIMIT 1`,
      [id],
    );
    if (!rows[0]) throw new ConflictException('Company was not saved.');
    return toCompany(rows[0]);
  }

  async updateStatus(id: string, status: CompanyStatus): Promise<CompanyRecord> {
    const existing = await this.findOne(id);
    if (existing.status === 'Rejected') {
      throw new ConflictException('Company is already Rejected and cannot be changed again.');
    }

    const now = new Date();
    if (existing.status === 'Pending') {
      if (status !== 'Active' && status !== 'Rejected') {
        throw new ConflictException('Pending company can only be Accepted (Active) or Rejected.');
      }

      if (status === 'Active') {
        const [adminRows] = await db.query<RowDataPacket[]>(
          "SELECT id, firstName, email FROM users WHERE companyId = ? AND role = 'ADMIN' AND deletedAt IS NULL LIMIT 1",
          [id],
        );
        const adminRow = adminRows[0];
        if (adminRow) {
          const password = this.createPassword();
          const passwordHash = await bcrypt.hash(password, 10);
          await db.query(
            "UPDATE users SET passwordHash = ?, status = 'Active', updatedAt = ? WHERE id = ?",
            [passwordHash, now, String(adminRow.id)],
          );
          await this.mail.sendLoginPassword(
            String(adminRow.email),
            String(adminRow.firstName || 'Admin'),
            existing.name,
            password,
          );
        }
        await db.query("UPDATE companies SET status = 'Active', updatedAt = ? WHERE id = ?", [now, id]);
      } else {
        await db.query("UPDATE companies SET status = 'Rejected', updatedAt = ? WHERE id = ?", [now, id]);
        await db.query("UPDATE users SET status = 'Inactive', updatedAt = ? WHERE companyId = ? AND role = 'ADMIN'", [now, id]);
      }
      return this.findOne(id);
    }

    // Active <-> Inactive toggle only
    if (status !== 'Active' && status !== 'Inactive') {
      throw new ConflictException(`Company is already ${existing.status} and can only be toggled between Active and Inactive.`);
    }
    if (existing.status === status) {
      return existing;
    }

    const [result] = await db.query<ResultSetHeader>(
      'UPDATE companies SET status = ?, updatedAt = ? WHERE id = ?',
      [status, now, id],
    );
    if (!result.affectedRows) throw new ConflictException('Company was not found.');
    await db.query('UPDATE users SET status = ?, updatedAt = ? WHERE companyId = ? AND role = ?', [status, now, id, 'ADMIN']);
    return this.findOne(id);
  }

  async deleteCompany(id: string): Promise<{ message: string; id: string }> {
    const [rows] = await db.query<RowDataPacket[]>('SELECT id, name FROM companies WHERE id = ? LIMIT 1', [id]);
    if (!rows[0]) {
      throw new NotFoundException('Company not found.');
    }

    const connection = await db.getConnection();
    const execDelete = async (sql: string, params: unknown[]) => {
      try {
        await connection.query(sql, params);
      } catch (error: any) {
        if (error?.code !== 'ER_NO_SUCH_TABLE') throw error;
      }
    };

    try {
      await connection.beginTransaction();

      // 1. Delete user login sessions & password reset tokens for all company users
      await execDelete('DELETE FROM refresh_tokens WHERE userId IN (SELECT id FROM users WHERE companyId = ?)', [id]);
      await execDelete('DELETE FROM password_resets WHERE userId IN (SELECT id FROM users WHERE companyId = ?)', [id]);

      // 2. Delete child tables without direct companyId
      await execDelete('DELETE FROM leave_days WHERE leaveId IN (SELECT id FROM leave_requests WHERE companyId = ?)', [id]);
      await execDelete(
        'DELETE FROM team_members WHERE teamId IN (SELECT id FROM teams WHERE companyId = ?) OR userId IN (SELECT id FROM users WHERE companyId = ?)',
        [id, id],
      );
      await execDelete(
        'DELETE FROM chat_group_members WHERE groupId IN (SELECT id FROM chat_groups WHERE companyId = ?) OR userId IN (SELECT id FROM users WHERE companyId = ?)',
        [id, id],
      );
      await execDelete(
        'DELETE FROM application_files WHERE applicationId IN (SELECT id FROM applications WHERE companyId = ?)',
        [id],
      );

      // 3. Delete all company-scoped tables
      const companyScopedTables = [
        'attendance_audits',
        'attendance_punches',
        'attendance',
        'company_events',
        'holidays',
        'attendance_settings',
        'team_messages',
        'staff_messages',
        'direct_messages',
        'chat_group_messages',
        'chat_groups',
        'documents',
        'leave_requests',
        'leave_types',
        'tasks',
        'teams',
        'departments',
        'notices',
        'company_notices',
        'payroll_audit_logs',
        'payroll_payment_logs',
        'payroll_record_versions',
        'payroll_hold_logs',
        'payroll_advance_recoveries',
        'payroll_advances',
        'payroll_salary_revisions',
        'payroll_records',
        'payroll_salary_structures',
        'payroll_bank_dates',
        'user_banks',
        'fcm_tokens',
        'premium_orders',
        'offer_letters',
        'applications',
        'job_openings',
        'resignations',
        'profile_photo_requests',
        'users',
      ];
      for (const table of companyScopedTables) {
        await execDelete(`DELETE FROM ${table} WHERE companyId = ?`, [id]);
      }

      // 3b. Delete snake_case company_id tables (AI assistant)
      await execDelete('DELETE FROM ai_audit_logs WHERE company_id = ?', [id]);
      await execDelete('DELETE FROM ai_generated_reports WHERE company_id = ?', [id]);
      await execDelete('DELETE FROM ai_conversations WHERE company_id = ?', [id]);

      // 4. Delete the company itself
      const [result] = await connection.query<ResultSetHeader>('DELETE FROM companies WHERE id = ?', [id]);
      if (!result.affectedRows) {
        throw new NotFoundException('Company not found.');
      }

      await connection.commit();
      return { message: `Company ${String(rows[0].name)} and all related data deleted.`, id };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async geofence(companyId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT name, officeLatitude, officeLongitude, geofenceRadiusMeters, geofenceEnabled FROM companies WHERE id = ? LIMIT 1',
      [companyId],
    );
    if (!rows[0]) throw new ConflictException('Company was not saved.');
    const row = rows[0];
    return {
      officeName: String(row.name || 'Office'),
      latitude: row.officeLatitude == null ? null : Number(row.officeLatitude),
      longitude: row.officeLongitude == null ? null : Number(row.officeLongitude),
      radiusMeters: Number(row.geofenceRadiusMeters || 500),
      enabled: Number(row.geofenceEnabled ?? 1) === 1,
    };
  }

  async saveGeofence(companyId: string, input: { latitude: number; longitude: number; radiusMeters: number; enabled: boolean }) {
    const [result] = await db.query<ResultSetHeader>(
      `UPDATE companies
       SET officeLatitude = ?, officeLongitude = ?, geofenceRadiusMeters = ?, geofenceEnabled = ?, updatedAt = ?
       WHERE id = ?`,
      [input.latitude, input.longitude, input.radiusMeters, input.enabled ? 1 : 0, new Date(), companyId],
    );
    if (!result.affectedRows) throw new ConflictException('Company was not saved.');
    return this.geofence(companyId);
  }

  private createPassword() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const bytes = randomBytes(10);
    let password = '';
    for (const byte of bytes) password += alphabet[byte % alphabet.length];
    return `Adm${password}`;
  }
}
