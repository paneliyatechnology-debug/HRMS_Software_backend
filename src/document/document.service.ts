import { Injectable, NotFoundException } from '@nestjs/common';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import type { DocumentRecord, DocumentWriteInput } from './document.model.js';

interface DocumentRow extends RowDataPacket {
  id: string;
  companyId: string;
  companyName: string | null;
  userId: string | null;
  userName: string | null;
  uploadedBy: string | null;
  uploadedByName: string | null;
  title: string;
  fileName: string;
  fileUrl: string;
  mimeType: string;
  createdAt: Date;
}

const DOCUMENT_SELECT = `SELECT d.id, d.companyId, c.name AS companyName, d.userId,
  TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS userName,
  d.uploadedBy,
  TRIM(CONCAT(IFNULL(owner.firstName, ''), ' ', IFNULL(owner.lastName, ''))) AS uploadedByName,
  d.title, d.fileName, d.fileUrl, d.mimeType, d.createdAt
  FROM documents d
  LEFT JOIN companies c ON c.id = d.companyId
  LEFT JOIN users u ON u.id = d.userId
  LEFT JOIN users owner ON owner.id = d.uploadedBy`;

const toDocument = (row: DocumentRow): DocumentRecord => ({
  id: row.id,
  companyId: row.companyId,
  companyName: row.companyName ?? null,
  userId: row.userId,
  userName: row.userName?.trim() || null,
  uploadedBy: row.uploadedBy,
  uploadedByName: row.uploadedByName?.trim() || null,
  title: row.title,
  fileName: row.fileName,
  fileUrl: row.fileUrl,
  mimeType: row.mimeType,
  createdAt: new Date(row.createdAt).toISOString(),
});

@Injectable()
export class DocumentService {
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS documents (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NULL,
        title VARCHAR(160) NOT NULL,
        fileName VARCHAR(255) NOT NULL,
        fileUrl VARCHAR(500) NOT NULL,
        mimeType VARCHAR(120) NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_documents_company (companyId),
        KEY idx_documents_user (userId)
      )
    `);
    try {
      await db.query('ALTER TABLE documents ADD COLUMN uploadedBy VARCHAR(36) NULL AFTER userId');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
  }

  async create(input: DocumentWriteInput): Promise<DocumentRecord> {
    const id = crypto.randomUUID();
    await db.query<ResultSetHeader>(
      `INSERT INTO documents (id, companyId, userId, uploadedBy, title, fileName, fileUrl, mimeType, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.companyId, input.userId || null, input.uploadedBy, input.title.trim(), input.fileName, input.fileUrl, input.mimeType, new Date()],
    );
    return this.findOne(id);
  }

  async update(id: string, input: { title: string; userId: string | null; fileName: string; fileUrl: string; mimeType: string }) {
    await db.query(
      'UPDATE documents SET title = ?, userId = ?, fileName = ?, fileUrl = ?, mimeType = ? WHERE id = ?',
      [input.title.trim(), input.userId, input.fileName, input.fileUrl, input.mimeType, id],
    );
    return this.findOne(id);
  }

  async delete(id: string) {
    await db.query('DELETE FROM documents WHERE id = ?', [id]);
  }

  async findPage(input: { companyId?: string; userId?: string; scope?: string; page: number; limit: number; viewerUserId?: string }) {
    const where: string[] = [];
    const params: string[] = [];
    if (input.companyId) {
      where.push('d.companyId = ?');
      params.push(input.companyId);
    }
    if (input.viewerUserId) {
      if (input.scope === 'company') {
        where.push('d.userId IS NULL');
      } else if (input.scope === 'employee') {
        where.push('d.userId = ?');
        params.push(input.viewerUserId);
      } else {
        where.push('(d.userId IS NULL OR d.userId = ?)');
        params.push(input.viewerUserId);
      }
    } else if (input.userId) {
      where.push('d.userId = ?');
      params.push(input.userId);
    } else if (input.scope === 'company') {
      where.push('d.userId IS NULL');
    } else if (input.scope === 'employee') {
      where.push('d.userId IS NOT NULL');
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [countRows] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM documents d ${clause}`, params);
    const total = Number(countRows[0]?.total || 0);
    const offset = (input.page - 1) * input.limit;
    const [rows] = await db.query<DocumentRow[]>(
      `${DOCUMENT_SELECT} ${clause} ORDER BY d.createdAt DESC LIMIT ? OFFSET ?`,
      [...params, input.limit, offset],
    );
    return {
      data: rows.map(toDocument),
      page: input.page,
      limit: input.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / input.limit)),
    };
  }

  async findOne(id: string): Promise<DocumentRecord> {
    const [rows] = await db.query<DocumentRow[]>(`${DOCUMENT_SELECT} WHERE d.id = ? LIMIT 1`, [id]);
    if (!rows[0]) throw new NotFoundException('Document not found.');
    return toDocument(rows[0]);
  }
}
