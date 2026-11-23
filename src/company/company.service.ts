import { ConflictException, Injectable } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import { MailService } from '../service/mail.service.js';
import { UserService } from '../user/user.service.js';
import type { CompanyRecord, CompanyRegisterInput } from './company.model.js';
import { requireActiveIndustry } from '../industry/industry.service.js';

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
  status: 'Active' | 'Inactive';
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
    ];
    for (const column of columns) {
      try {
        await db.query(`ALTER TABLE companies ${column}`);
      } catch (error: any) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
      }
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
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?)`,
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
        status: 'Active',
      });
    } catch (error) {
      await db.query('DELETE FROM companies WHERE id = ?', [companyId]);
      throw error;
    }

    try {
      await this.mail.sendLoginPassword(email, input.firstName.trim(), input.companyName.trim(), password);
    } catch (error) {
      await db.query('DELETE FROM users WHERE id = ?', [admin.id]);
      await db.query('DELETE FROM companies WHERE id = ?', [companyId]);
      throw error;
    }

    const company = await this.findOne(companyId);
    return {
      message: 'Company registered. The login password was sent to the company email.',
      company,
      admin,
    };
  }

  async findPage(input: { page: number; limit: number; search?: string; status?: string }) {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (input.status === 'Active' || input.status === 'Inactive') {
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

  private createPassword() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const bytes = randomBytes(10);
    let password = '';
    for (const byte of bytes) password += alphabet[byte % alphabet.length];
    return `Adm${password}`;
  }
}
