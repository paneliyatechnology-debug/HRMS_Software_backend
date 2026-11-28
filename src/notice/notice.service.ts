import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';

export interface NoticeInput {
  id: string;
  kind: string;
  title: string;
  message: string;
  module: string;
  createdAt: string;
}

interface NoticeRow extends RowDataPacket {
  id: string;
  kind: string;
  title: string;
  message: string;
  module: string;
  createdAt: Date;
}

@Injectable()
export class NoticeService {
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS notices (
        id VARCHAR(80) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        kind VARCHAR(20) NOT NULL,
        title VARCHAR(160) NOT NULL,
        message VARCHAR(500) NOT NULL,
        module VARCHAR(40) NOT NULL,
        createdAt DATETIME(3) NOT NULL,
        readAt DATETIME(3) NULL,
        PRIMARY KEY (userId, id),
        KEY idx_notices_user (userId, readAt, createdAt)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS company_notices (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        title VARCHAR(160) NOT NULL,
        content VARCHAR(2000) NOT NULL,
        priority VARCHAR(20) NOT NULL,
        targetAudience VARCHAR(20) NOT NULL,
        targetUserId VARCHAR(36) NULL,
        targetUserName VARCHAR(160) NULL,
        departmentId VARCHAR(36) NULL,
        departmentName VARCHAR(80) NULL,
        authorId VARCHAR(36) NOT NULL,
        authorName VARCHAR(160) NOT NULL,
        authorRole VARCHAR(40) NOT NULL,
        createdAt DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_company_notices (companyId, createdAt)
      )
    `);
  }

  async usersForRoom(companyId: string, roomName: string) {
    const roles = roomName === `notice-leave:${companyId}`
      ? ['ADMIN', 'HR']
      : roomName === `notice-task:${companyId}`
        ? ['ADMIN', 'MANAGER']
        : [];
    if (!roles.length) return [];
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id FROM users WHERE companyId = ? AND status = 'Active' AND role IN (${roles.map(() => '?').join(',')})`,
      [companyId, ...roles],
    );
    return rows.map((row) => String(row.id));
  }

  async save(companyId: string, userIds: string[], notice: NoticeInput) {
    const people = [...new Set(userIds.filter(Boolean))];
    if (!people.length) return;
    const createdAt = new Date(notice.createdAt);
    const values = people.map((userId) => [
      notice.id.slice(0, 80),
      companyId,
      userId,
      notice.kind.slice(0, 20),
      notice.title.slice(0, 160),
      notice.message.slice(0, 500),
      notice.module.slice(0, 40),
      createdAt,
    ]);
    await db.query(
      'INSERT IGNORE INTO notices (id, companyId, userId, kind, title, message, module, createdAt) VALUES ?',
      [values],
    );
  }

  async list(companyId: string, userId: string, page = 1, limit = 20) {
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(100, Math.max(1, limit));
    const offset = (safePage - 1) * safeLimit;

    const [[countRow]] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total
       FROM notices
       WHERE companyId = ? AND userId = ? AND readAt IS NULL`,
      [companyId, userId],
    );
    const total = Number(countRow?.total || 0);

    const [rows] = await db.query<NoticeRow[]>(
      `SELECT id, kind, title, message, module, createdAt
       FROM notices
       WHERE companyId = ? AND userId = ? AND readAt IS NULL
       ORDER BY createdAt DESC
       LIMIT ? OFFSET ?`,
      [companyId, userId, safeLimit, offset],
    );
    return {
      data: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        message: row.message,
        module: row.module,
        createdAt: new Date(row.createdAt).toISOString(),
      })),
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    };
  }

  async dismiss(companyId: string, userId: string, id: string) {
    await db.query<ResultSetHeader>(
      'UPDATE notices SET readAt = ? WHERE companyId = ? AND userId = ? AND id = ? AND readAt IS NULL',
      [new Date(), companyId, userId, id],
    );
    return { message: 'Notice cleared.' };
  }

  async markRead(companyId: string, userId: string, id: string) {
    await db.query<ResultSetHeader>(
      'UPDATE notices SET readAt = ? WHERE companyId = ? AND userId = ? AND id = ? AND readAt IS NULL',
      [new Date(), companyId, userId, id],
    );
    return { message: 'Notice marked as read.' };
  }

  async markAllRead(companyId: string, userId: string) {
    await db.query<ResultSetHeader>(
      'UPDATE notices SET readAt = ? WHERE companyId = ? AND userId = ? AND readAt IS NULL',
      [new Date(), companyId, userId],
    );
    return { message: 'All notices marked as read.' };
  }

  async createBoard(input: {
    companyId: string;
    authorId: string;
    authorName: string;
    authorRole: string;
    title: string;
    content: string;
    priority: string;
    audience: string;
    targetUserId?: string;
    departmentName?: string;
  }) {
    const title = input.title.trim();
    const content = input.content.trim();
    if (!title) throw new BadRequestException('title is required.');
    if (!content) throw new BadRequestException('content is required.');
    if (title.length > 160) throw new BadRequestException('title must be 160 characters or less.');
    if (content.length > 2000) throw new BadRequestException('content must be 2000 characters or less.');
    const priority = ['Low', 'Medium', 'High', 'Urgent'].includes(input.priority) ? input.priority : 'Medium';
    const audience = input.audience === 'Individual' || input.audience === 'Management'
      ? 'Individual'
      : input.audience === 'Department'
        ? 'Department'
        : 'All';

    let targetUserId: string | null = null;
    let targetUserName: string | null = null;
    let departmentId: string | null = null;
    let departmentName: string | null = null;
    let recipientIds: string[] = [];

    if (audience === 'Individual') {
      const targetId = String(input.targetUserId || '').trim();
      if (!targetId) throw new BadRequestException('targetEmployeeId is required.');
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT id, firstName, lastName, role FROM users WHERE id = ? AND companyId = ? AND status = 'Active' LIMIT 1`,
        [targetId, input.companyId],
      );
      if (!rows[0]) throw new BadRequestException('That user is not in this company.');
      if (rows[0].role === 'ADMIN') throw new BadRequestException('Admin does not receive notices.');
      targetUserId = String(rows[0].id);
      targetUserName = `${rows[0].firstName} ${rows[0].lastName}`.trim();
      recipientIds = [targetUserId];
    } else if (audience === 'Department') {
      const name = String(input.departmentName || '').trim();
      if (!name) throw new BadRequestException('departmentName is required.');
      const [departments] = await db.query<RowDataPacket[]>(
        'SELECT id, name FROM departments WHERE companyId = ? AND name = ? LIMIT 1',
        [input.companyId, name],
      );
      if (!departments[0]) throw new BadRequestException('Department not found.');
      departmentId = String(departments[0].id);
      departmentName = String(departments[0].name);
      const [people] = await db.query<RowDataPacket[]>(
        `SELECT id FROM users WHERE companyId = ? AND departmentId = ? AND status = 'Active' AND role <> 'ADMIN'`,
        [input.companyId, departmentId],
      );
      recipientIds = people.map((row) => String(row.id));
    } else {
      const [people] = await db.query<RowDataPacket[]>(
        `SELECT id FROM users WHERE companyId = ? AND status = 'Active' AND role <> 'ADMIN'`,
        [input.companyId],
      );
      recipientIds = people.map((row) => String(row.id));
    }

    const id = crypto.randomUUID();
    const createdAt = new Date();
    await db.query(
      `INSERT INTO company_notices
        (id, companyId, title, content, priority, targetAudience, targetUserId, targetUserName, departmentId, departmentName, authorId, authorName, authorRole, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.companyId, title, content, priority, audience, targetUserId, targetUserName, departmentId, departmentName, input.authorId, input.authorName, input.authorRole, createdAt],
    );
    const notice = this.toBoard({
      id,
      title,
      content,
      priority,
      targetAudience: audience,
      targetUserId,
      targetUserName,
      departmentId,
      departmentName,
      authorName: input.authorName,
      authorRole: input.authorRole,
      createdAt,
    });
    return { notice, recipientIds: recipientIds.filter((userId) => userId !== input.authorId) };
  }

  async listBoard(companyId: string, userId: string, office: boolean, authorOnly = false) {
    const params: string[] = [companyId];
    let where = 'companyId = ?';
    if (authorOnly) {
      where += ' AND authorId = ?';
      params.push(userId);
    } else if (!office) {
      const [me] = await db.query<RowDataPacket[]>('SELECT departmentId FROM users WHERE id = ? LIMIT 1', [userId]);
      where += ` AND (targetAudience = 'All' OR targetUserId = ? OR (targetAudience = 'Department' AND departmentId = ?))`;
      params.push(userId, String(me[0]?.departmentId || ''));
    }
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, title, content, priority, targetAudience, targetUserId, targetUserName, departmentId, departmentName, authorName, authorRole, createdAt
       FROM company_notices WHERE ${where} ORDER BY createdAt DESC LIMIT 100`,
      params,
    );
    return rows.map((row) => this.toBoard(row));
  }

  async deleteBoard(companyId: string, id: string) {
    const [result] = await db.query<ResultSetHeader>('DELETE FROM company_notices WHERE companyId = ? AND id = ?', [companyId, id]);
    if (!result.affectedRows) throw new NotFoundException('Notice not found.');
    return { message: 'Notice deleted.' };
  }

  private toBoard(row: RowDataPacket | Record<string, unknown>) {
    const audience = String(row.targetAudience) === 'Individual' ? 'Management' : String(row.targetAudience);
    const createdAt = new Date(row.createdAt as string | Date);
    const month = String(createdAt.getMonth() + 1).padStart(2, '0');
    const day = String(createdAt.getDate()).padStart(2, '0');
    return {
      id: String(row.id),
      title: String(row.title),
      content: String(row.content),
      publishDate: `${createdAt.getFullYear()}-${month}-${day}`,
      targetAudience: audience,
      targetEmployeeId: row.targetUserId ? String(row.targetUserId) : undefined,
      targetEmployeeName: row.targetUserName ? String(row.targetUserName) : undefined,
      departmentId: row.departmentId ? String(row.departmentId) : undefined,
      departmentName: row.departmentName ? String(row.departmentName) : undefined,
      priority: String(row.priority),
      authorName: String(row.authorName),
      authorRole: String(row.authorRole),
    };
  }

  async clear(companyId: string, userId: string) {
    await db.query<ResultSetHeader>(
      'UPDATE notices SET readAt = ? WHERE companyId = ? AND userId = ? AND readAt IS NULL',
      [new Date(), companyId, userId],
    );
    return { message: 'Notifications cleared.' };
  }
}
