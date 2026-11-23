import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import type { SupportKind, SupportRecord, SupportStatus } from './support.model.js';

interface SupportRow extends RowDataPacket {
  id: string;
  kind: SupportKind;
  name: string;
  email: string;
  phone: string | null;
  companyName: string | null;
  message: string;
  status: SupportStatus;
  createdAt: Date;
  updatedAt: Date;
}

const toSupport = (row: SupportRow): SupportRecord => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  email: row.email,
  phone: row.phone,
  companyName: row.companyName,
  message: row.message,
  status: row.status,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

@Injectable()
export class SupportService {
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS support_requests (
        id VARCHAR(36) NOT NULL,
        kind ENUM('Demo','Contact') NOT NULL,
        name VARCHAR(80) NOT NULL,
        email VARCHAR(160) NOT NULL,
        phone VARCHAR(20) NULL,
        companyName VARCHAR(160) NULL,
        message VARCHAR(1000) NOT NULL,
        status ENUM('New','Read','Closed') NOT NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_support_kind_status (kind, status)
      )
    `);
  }

  async create(input: {
    kind: SupportKind;
    name: string;
    email: string;
    phone: string | null;
    companyName: string | null;
    message: string;
  }): Promise<SupportRecord> {
    const now = new Date();
    const id = randomUUID();
    await db.query(
      `INSERT INTO support_requests
        (id, kind, name, email, phone, companyName, message, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'New', ?, ?)`,
      [id, input.kind, input.name, input.email, input.phone, input.companyName, input.message, now, now],
    );
    return this.findOne(id);
  }

  async findPage(input: { page: number; limit: number; kind?: string; status?: string; search?: string }) {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (input.kind === 'Demo' || input.kind === 'Contact') {
      where.push('kind = ?');
      params.push(input.kind);
    }
    if (input.status === 'New' || input.status === 'Read' || input.status === 'Closed') {
      where.push('status = ?');
      params.push(input.status);
    }
    const search = input.search?.trim();
    if (search) {
      where.push('(name LIKE ? OR email LIKE ? OR IFNULL(phone, "") LIKE ? OR IFNULL(companyName, "") LIKE ?)');
      const like = `%${search}%`;
      params.push(like, like, like, like);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [countRows] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM support_requests ${clause}`, params);
    const total = Number(countRows[0]?.total || 0);
    const offset = (input.page - 1) * input.limit;
    const [rows] = await db.query<SupportRow[]>(
      `SELECT * FROM support_requests ${clause} ORDER BY createdAt DESC LIMIT ? OFFSET ?`,
      [...params, input.limit, offset],
    );
    return {
      data: rows.map(toSupport),
      page: input.page,
      limit: input.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / input.limit)),
    };
  }

  async findOne(id: string): Promise<SupportRecord> {
    const [rows] = await db.query<SupportRow[]>('SELECT * FROM support_requests WHERE id = ? LIMIT 1', [id]);
    if (!rows[0]) throw new NotFoundException('Support request not found.');
    return toSupport(rows[0]);
  }

  async updateStatus(id: string, status: SupportStatus): Promise<SupportRecord> {
    await this.findOne(id);
    await db.query('UPDATE support_requests SET status = ?, updatedAt = ? WHERE id = ?', [status, new Date(), id]);
    return this.findOne(id);
  }
}
