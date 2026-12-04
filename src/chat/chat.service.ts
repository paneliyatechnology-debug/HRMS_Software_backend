import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import { hasPermission } from '../permission/permission.model.js';
import { CloudinaryService } from '../service/cloudinary.service.js';
import type { UserRecord } from '../user/user.model.js';
import type { TeamChatMessage } from './chat.model.js';

export interface ChatMediaAttachment {
  id: string;
  name: string;
  size: string;
  type: 'image' | 'audio';
  url: string;
  mimeType?: string;
  duration?: number;
}

interface MessageRow extends RowDataPacket {
  id: string;
  teamId: string;
  employeeId: string;
  companyId: string;
  userId: string;
  firstName: string;
  lastName: string;
  text: string;
  attachmentJson?: string | null;
  createdAt: Date;
  readAt: Date | null;
}

@Injectable()
export class ChatService {
  constructor(@Optional() private readonly cloudinary?: CloudinaryService) {}
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS team_messages (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        teamId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        text VARCHAR(2000) NOT NULL,
        createdAt DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_team_messages (teamId, createdAt)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS staff_messages (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        employeeId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        text VARCHAR(2000) NOT NULL,
        createdAt DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_staff_messages (companyId, employeeId, createdAt)
      )
    `);
    try {
      await db.query('ALTER TABLE staff_messages ADD COLUMN readAt DATETIME(3) NULL AFTER createdAt');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS direct_messages (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        userLow VARCHAR(36) NOT NULL,
        userHigh VARCHAR(36) NOT NULL,
        senderId VARCHAR(36) NOT NULL,
        text VARCHAR(2000) NOT NULL,
        attachmentJson LONGTEXT NULL,
        createdAt DATETIME(3) NOT NULL,
        readAt DATETIME(3) NULL,
        PRIMARY KEY (id),
        KEY idx_direct_messages (companyId, userLow, userHigh, createdAt)
      )
    `);
    try {
      await db.query('ALTER TABLE direct_messages ADD COLUMN attachmentJson LONGTEXT NULL AFTER text');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS chat_groups (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        name VARCHAR(80) NOT NULL,
        avatarUrl VARCHAR(500) NULL,
        createdBy VARCHAR(36) NOT NULL,
        createdAt DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_chat_groups_company (companyId)
      )
    `);
    try {
      await db.query('ALTER TABLE chat_groups ADD COLUMN avatarUrl VARCHAR(500) NULL AFTER name');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS chat_group_members (
        id VARCHAR(36) NOT NULL,
        groupId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        createdAt DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_chat_group_member (groupId, userId)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS chat_group_messages (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        groupId VARCHAR(36) NOT NULL,
        senderId VARCHAR(36) NOT NULL,
        text VARCHAR(2000) NOT NULL,
        attachmentJson LONGTEXT NULL,
        createdAt DATETIME(3) NOT NULL,
        PRIMARY KEY (id),
        KEY idx_chat_group_messages (groupId, createdAt)
      )
    `);
    try {
      await db.query('ALTER TABLE chat_group_messages ADD COLUMN attachmentJson LONGTEXT NULL AFTER text');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
  }

  async list(actor: UserRecord, teamId: string, page = 1, limit = 30) {
    await this.assertTeam(actor, teamId);
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(50, Math.max(1, limit));
    const offset = (safePage - 1) * safeLimit;
    const [countRows] = await db.query<RowDataPacket[]>(
      'SELECT COUNT(*) AS total FROM team_messages WHERE teamId = ? AND companyId = ?',
      [teamId, actor.companyId],
    );
    const total = Number(countRows[0]?.total || 0);
    const [rows] = await db.query<MessageRow[]>(
      `SELECT m.id, m.teamId, m.userId, u.firstName, u.lastName, m.text, m.createdAt
       FROM team_messages m
       JOIN users u ON u.id = m.userId
       WHERE m.teamId = ? AND m.companyId = ?
       ORDER BY m.createdAt DESC
       LIMIT ? OFFSET ?`,
      [teamId, actor.companyId, safeLimit, offset],
    );
    return {
      data: rows.map(toMessage).reverse(),
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / safeLimit),
    };
  }

  async send(actor: UserRecord, teamId: string, text: string) {
    await this.assertTeam(actor, teamId);
    const clean = text.trim();
    if (!clean) throw new BadRequestException('text is required.');
    if (clean.length > 2000) throw new BadRequestException('text must be 2000 characters or less.');
    const id = crypto.randomUUID();
    const createdAt = new Date();
    await db.query(
      'INSERT INTO team_messages (id, companyId, teamId, userId, text, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
      [id, actor.companyId, teamId, actor.id, clean, createdAt],
    );
    return toMessage({
      id,
      teamId,
      userId: actor.id,
      firstName: actor.firstName,
      lastName: actor.lastName,
      text: clean,
      createdAt,
    } as MessageRow);
  }

  async ensureCompanyChat(actor: UserRecord) {
    if (!actor.companyId || actor.status !== 'Active') return;
    const companyId = actor.companyId;
    const now = new Date();
    const departmentId = await this.roomRow(
      'SELECT id FROM departments WHERE companyId = ? AND name = ? LIMIT 1',
      [companyId, 'General'],
      'INSERT INTO departments (id, companyId, name, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)',
      [crypto.randomUUID(), companyId, 'General', now, now],
    );
    const teamId = await this.roomRow(
      'SELECT id FROM teams WHERE companyId = ? AND departmentId = ? AND name = ? LIMIT 1',
      [companyId, departmentId, 'Company Chat'],
      'INSERT INTO teams (id, companyId, departmentId, name, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), companyId, departmentId, 'Company Chat', now, now],
    );
    if (hasPermission(actor.role, 'team.manage') || hasPermission(actor.role, 'company.manage')) return;
    const [members] = await db.query<RowDataPacket[]>(
      'SELECT id FROM team_members WHERE teamId = ? AND userId = ? LIMIT 1',
      [teamId, actor.id],
    );
    if (members[0]) return;
    try {
      await db.query('INSERT INTO team_members (id, teamId, userId, createdAt) VALUES (?, ?, ?, ?)', [
        crypto.randomUUID(),
        teamId,
        actor.id,
        now,
      ]);
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_ENTRY') throw error;
    }
  }

  private async roomRow(selectSql: string, selectParams: string[], insertSql: string, insertParams: Array<string | Date>) {
    const [existing] = await db.query<RowDataPacket[]>(selectSql, selectParams);
    if (existing[0]) return String(existing[0].id);
    try {
      await db.query(insertSql, insertParams);
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_ENTRY') throw error;
    }
    const [rows] = await db.query<RowDataPacket[]>(selectSql, selectParams);
    if (!rows[0]) throw new BadRequestException('Company chat could not be opened.');
    return String(rows[0].id);
  }

  async myTeams(actor: UserRecord) {
    await this.ensureCompanyChat(actor);
    const ids = await this.teamIdsFor(actor);
    if (!ids.length) return { data: [] };
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT t.id, t.name, d.name AS departmentName,
              (SELECT m.text FROM team_messages m WHERE m.teamId = t.id ORDER BY m.createdAt DESC LIMIT 1) AS lastMessage,
              (SELECT m.createdAt FROM team_messages m WHERE m.teamId = t.id ORDER BY m.createdAt DESC LIMIT 1) AS lastMessageAt
       FROM teams t
       LEFT JOIN departments d ON d.id = t.departmentId
       WHERE t.id IN (${ids.map(() => '?').join(',')})
       ORDER BY CASE WHEN t.name = 'Company Chat' THEN 0 ELSE 1 END, t.name`,
      ids,
    );
    return {
      data: rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        departmentName: row.departmentName ? String(row.departmentName) : '',
        lastMessage: row.lastMessage ? String(row.lastMessage) : '',
        lastMessageAt: row.lastMessageAt ? new Date(row.lastMessageAt).toISOString() : '',
      })),
    };
  }

  async teamIdsFor(actor: UserRecord) {
    if (!actor.companyId || actor.status !== 'Active') return [];
    if (hasPermission(actor.role, 'team.manage') || hasPermission(actor.role, 'company.manage')) {
      const [rows] = await db.query<RowDataPacket[]>('SELECT id FROM teams WHERE companyId = ?', [actor.companyId]);
      return rows.map((row) => String(row.id));
    }
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT t.id
       FROM teams t
       LEFT JOIN team_members m ON m.teamId = t.id AND m.userId = ?
       WHERE t.companyId = ? AND (m.userId IS NOT NULL OR t.leaderId = ?)`,
      [actor.id, actor.companyId, actor.id],
    );
    return rows.map((row) => String(row.id));
  }

  async assertTeam(actor: UserRecord, teamId: string) {
    if (actor.status !== 'Active') throw new ForbiddenException('Inactive users cannot use team chat.');
    if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
    const [teams] = await db.query<RowDataPacket[]>(
      'SELECT id, leaderId FROM teams WHERE id = ? AND companyId = ? LIMIT 1',
      [teamId, actor.companyId],
    );
    const team = teams[0];
    if (!team) throw new NotFoundException('Team not found.');
    if (hasPermission(actor.role, 'team.manage') || hasPermission(actor.role, 'company.manage')) return;
    if (String(team.leaderId || '') === actor.id) return;
    const [members] = await db.query<RowDataPacket[]>(
      'SELECT id FROM team_members WHERE teamId = ? AND userId = ? LIMIT 1',
      [teamId, actor.id],
    );
    if (!members[0]) throw new ForbiddenException('You are not in this team.');
  }

  async directContacts(actor: UserRecord) {
    this.assertCompany(actor);
    const office = this.canManageStaff(actor) ? 1 : 0;
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT u.id, u.firstName, u.lastName, u.role, u.avatarUrl,
              (SELECT m.text FROM direct_messages m
                WHERE m.companyId = u.companyId AND m.userLow = LEAST(u.id, ?) AND m.userHigh = GREATEST(u.id, ?)
                ORDER BY m.createdAt DESC LIMIT 1) AS lastMessage,
              (SELECT m.createdAt FROM direct_messages m
                WHERE m.companyId = u.companyId AND m.userLow = LEAST(u.id, ?) AND m.userHigh = GREATEST(u.id, ?)
                ORDER BY m.createdAt DESC LIMIT 1) AS lastMessageAt
       FROM users u
       WHERE u.companyId = ? AND u.status = 'Active' AND u.id <> ?
         AND (? = 1 OR u.role IN ('ADMIN', 'HR', 'MANAGER'))
       ORDER BY FIELD(u.role, 'ADMIN', 'HR', 'MANAGER', 'EMPLOYEE'), u.firstName, u.lastName`,
      [actor.id, actor.id, actor.id, actor.id, actor.companyId, actor.id, office],
    );
    return {
      data: rows.map((row) => ({
        userId: String(row.id),
        name: `${row.firstName || ''} ${row.lastName || ''}`.trim(),
        role: String(row.role),
        avatarUrl: row.avatarUrl ? String(row.avatarUrl) : '',
        lastMessage: row.lastMessage ? String(row.lastMessage) : '',
        lastMessageAt: row.lastMessageAt ? new Date(row.lastMessageAt).toISOString() : '',
      })),
    };
  }

  async listDirect(actor: UserRecord, otherId: string, page = 1, limit = 50) {
    const pair = await this.assertDirect(actor, otherId);
    const safeLimit = Math.min(50, Math.max(1, limit));
    const offset = (Math.max(1, page) - 1) * safeLimit;
    const [rows] = await db.query<MessageRow[]>(
      `SELECT m.id, m.senderId AS userId, u.firstName, u.lastName, m.text, m.attachmentJson, m.createdAt, m.readAt
       FROM direct_messages m
       JOIN users u ON u.id = m.senderId
       WHERE m.companyId = ? AND m.userLow = ? AND m.userHigh = ?
       ORDER BY m.createdAt DESC
       LIMIT ? OFFSET ?`,
      [actor.companyId, pair.low, pair.high, safeLimit, offset],
    );
    return {
      data: rows.map((row) => ({
        ...toStaffMessage({ ...row, employeeId: otherId, companyId: actor.companyId || '' } as MessageRow),
        recipientId: row.userId === actor.id ? otherId : actor.id,
      })).reverse(),
    };
  }

  async clearDirect(actor: UserRecord, otherId: string) {
    const pair = await this.assertDirect(actor, otherId);
    await db.query(
      'DELETE FROM direct_messages WHERE companyId = ? AND userLow = ? AND userHigh = ?',
      [actor.companyId, pair.low, pair.high],
    );
    return { message: 'Chat cleared.', companyId: actor.companyId || '', userIds: [actor.id, otherId] };
  }

  async clearAllDirectAndGroups(actor: UserRecord) {
    this.assertCompany(actor);
    await db.query(
      'DELETE FROM direct_messages WHERE companyId = ? AND (userLow = ? OR userHigh = ?)',
      [actor.companyId, actor.id, actor.id],
    );
    await db.query(
      `DELETE m FROM chat_group_messages m
       JOIN chat_group_members gm ON gm.groupId = m.groupId
       WHERE m.companyId = ? AND gm.userId = ?`,
      [actor.companyId, actor.id],
    );
    return { message: 'All chats cleared.', companyId: actor.companyId || '' };
  }

  async sendDirect(actor: UserRecord, otherId: string, text: string, rawAttachment?: unknown) {
    const pair = await this.assertDirect(actor, otherId);
    const clean = text.trim();
    const attachment = await this.prepareAttachment(rawAttachment);
    if (!clean && !attachment) throw new BadRequestException('Message text or attachment is required.');
    if (clean.length > 2000) throw new BadRequestException('text must be 2000 characters or less.');
    const id = crypto.randomUUID();
    const createdAt = new Date();
    await db.query(
      'INSERT INTO direct_messages (id, companyId, userLow, userHigh, senderId, text, attachmentJson, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, actor.companyId, pair.low, pair.high, actor.id, clean, attachment ? JSON.stringify(attachment) : null, createdAt],
    );
    return {
      id,
      companyId: actor.companyId || '',
      senderId: actor.id,
      recipientId: otherId,
      userId: actor.id,
      userName: `${actor.firstName} ${actor.lastName}`.trim(),
      text: clean,
      ...(attachment ? { attachment } : {}),
      createdAt: createdAt.toISOString(),
      readAt: null,
    };
  }

  async markDirectRead(actor: UserRecord, otherId: string) {
    const pair = await this.assertDirect(actor, otherId);
    const readAt = new Date();
    const [result] = await db.query<ResultSetHeader>(
      'UPDATE direct_messages SET readAt = ? WHERE companyId = ? AND userLow = ? AND userHigh = ? AND senderId <> ? AND readAt IS NULL',
      [readAt, actor.companyId, pair.low, pair.high, actor.id],
    );
    if (!result.affectedRows) return null;
    return {
      companyId: actor.companyId || '',
      readerId: actor.id,
      otherId,
      readAt: readAt.toISOString(),
    };
  }

  private async assertDirect(actor: UserRecord, otherId: string) {
    this.assertCompany(actor);
    if (!otherId || otherId === actor.id) throw new BadRequestException('Choose another person.');
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT id, role FROM users WHERE id = ? AND companyId = ? AND status = ? LIMIT 1',
      [otherId, actor.companyId, 'Active'],
    );
    const other = rows[0];
    if (!other) throw new NotFoundException('Person not found.');
    const office = new Set(['ADMIN', 'HR', 'MANAGER']);
    if (!this.canManageStaff(actor) && !office.has(String(other.role))) {
      throw new ForbiddenException('You can message Admin, HR, or Manager.');
    }
    const [low, high] = actor.id < otherId ? [actor.id, otherId] : [otherId, actor.id];
    return { low, high };
  }

  async listGroups(actor: UserRecord) {
    this.assertCompany(actor);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT g.id, g.name, g.avatarUrl,
              g.createdBy,
              (SELECT COUNT(*) FROM chat_group_members WHERE groupId = g.id) AS memberCount,
              (SELECT text FROM chat_group_messages WHERE groupId = g.id ORDER BY createdAt DESC LIMIT 1) AS lastMessage,
              (SELECT createdAt FROM chat_group_messages WHERE groupId = g.id ORDER BY createdAt DESC LIMIT 1) AS lastMessageAt
       FROM chat_groups g
       JOIN chat_group_members me ON me.groupId = g.id AND me.userId = ?
       WHERE g.companyId = ?
       ORDER BY g.createdAt DESC`,
      [actor.id, actor.companyId],
    );
    return {
      data: rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        avatarUrl: row.avatarUrl ? String(row.avatarUrl) : '',
        createdBy: String(row.createdBy || ''),
        memberCount: Number(row.memberCount || 0),
        lastMessage: row.lastMessage ? String(row.lastMessage) : '',
        lastMessageAt: row.lastMessageAt ? new Date(row.lastMessageAt).toISOString() : '',
      })),
    };
  }

  async createGroup(actor: UserRecord, name: string, memberIds: string[], avatarUrl?: string | null) {
    this.assertOffice(actor);
    const clean = name.trim();
    if (!clean) throw new BadRequestException('Group name is required.');
    if (clean.length > 80) throw new BadRequestException('Group name must be 80 characters or less.');
    const allowedRoles = String(actor.role) === 'ADMIN'
      ? ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']
      : ['ADMIN', 'HR', 'MANAGER'];
    const [officeRows] = await db.query<RowDataPacket[]>(
      `SELECT id, role FROM users WHERE companyId = ? AND status = 'Active' AND role IN (${allowedRoles.map(() => '?').join(', ')})`,
      [actor.companyId, ...allowedRoles],
    );
    const officeIds = new Set(officeRows.map((row) => String(row.id)));
    const adminIds = officeRows.filter((row) => String(row.role) === 'ADMIN').map((row) => String(row.id));
    const picked = memberIds.map((id) => String(id || '').trim()).filter((id) => officeIds.has(id));
    const people = [...new Set([actor.id, ...picked, ...adminIds])];
    if (people.length < 2) throw new BadRequestException('Add at least one member.');
    const groupId = crypto.randomUUID();
    const now = new Date();
    const cleanAvatar = avatarUrl ? String(avatarUrl).trim().slice(0, 500) : null;
    await db.query(
      'INSERT INTO chat_groups (id, companyId, name, avatarUrl, createdBy, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
      [groupId, actor.companyId, clean, cleanAvatar, actor.id, now],
    );
    for (const userId of people) {
      await this.assertCompanyUser(actor, userId);
      await db.query(
        'INSERT INTO chat_group_members (id, groupId, userId, createdAt) VALUES (?, ?, ?, ?)',
        [crypto.randomUUID(), groupId, userId, now],
      );
    }
    const actorName = `${actor.firstName} ${actor.lastName}`.trim() || 'Someone';
    const chat = await this.postGroupNotice(actor, groupId, `${actorName} created this group`);
    return { id: groupId, name: clean, avatarUrl: cleanAvatar || '', memberCount: people.length, companyId: actor.companyId || '', memberIds: people, chat };
  }

  async updateGroupProfile(
    actor: UserRecord,
    groupId: string,
    input: { name?: string; avatarUrl?: string | null },
  ) {
    const group = await this.groupRow(actor, groupId);
    this.assertGroupBoss(actor, group);
    const nextName = input.name !== undefined ? input.name.trim() : String(group.name || '');
    if (!nextName) throw new BadRequestException('Group name is required.');
    if (nextName.length > 80) throw new BadRequestException('Group name must be 80 characters or less.');
    const nextAvatar =
      input.avatarUrl !== undefined
        ? (input.avatarUrl ? String(input.avatarUrl).trim().slice(0, 500) : null)
        : (group.avatarUrl ? String(group.avatarUrl) : null);

    await db.query(
      'UPDATE chat_groups SET name = ?, avatarUrl = ? WHERE id = ? AND companyId = ?',
      [nextName, nextAvatar, groupId, actor.companyId],
    );
    const actorName = `${actor.firstName} ${actor.lastName}`.trim() || 'Someone';
    const note =
      input.avatarUrl !== undefined && nextName !== String(group.name || '')
        ? `${actorName} updated the group profile`
        : input.avatarUrl !== undefined
          ? `${actorName} updated the group photo`
          : `${actorName} renamed the group to ${nextName}`;
    const chat = await this.postGroupNotice(actor, groupId, note);
    const memberIds = await this.groupMemberIds(groupId);
    return {
      id: groupId,
      name: nextName,
      avatarUrl: nextAvatar || '',
      companyId: actor.companyId || '',
      memberIds,
      chat,
    };
  }

  async addGroupMember(actor: UserRecord, groupId: string, userId: string) {
    this.assertOffice(actor);
    await this.assertGroupMember(actor, groupId);
    await this.assertCompanyUser(actor, userId);
    const [existing] = await db.query<RowDataPacket[]>(
      'SELECT id FROM chat_group_members WHERE groupId = ? AND userId = ? LIMIT 1',
      [groupId, userId],
    );
    if (existing[0]) return { message: 'Already in the group.', companyId: actor.companyId || '', memberIds: [userId], chat: null };
    await db.query(
      'INSERT INTO chat_group_members (id, groupId, userId, createdAt) VALUES (?, ?, ?, ?)',
      [crypto.randomUUID(), groupId, userId, new Date()],
    );
    const actorName = `${actor.firstName} ${actor.lastName}`.trim() || 'Someone';
    const chat = await this.postGroupNotice(actor, groupId, `${actorName} added ${await this.personName(userId)}`);
    return { message: 'Member added.', companyId: actor.companyId || '', memberIds: chat.memberIds, chat };
  }

  async listGroupMembers(actor: UserRecord, groupId: string) {
    const group = await this.groupRow(actor, groupId);
    if (!this.isGroupBoss(actor, group)) await this.assertGroupMember(actor, groupId);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT u.id, u.firstName, u.lastName, u.role
       FROM chat_group_members m
       JOIN users u ON u.id = m.userId
       WHERE m.groupId = ?
       ORDER BY FIELD(u.role, 'ADMIN', 'HR', 'MANAGER', 'EMPLOYEE'), u.firstName, u.lastName`,
      [groupId],
    );
    return {
      createdBy: String(group.createdBy || ''),
      data: rows.map((row) => ({
        userId: String(row.id),
        name: `${row.firstName || ''} ${row.lastName || ''}`.trim(),
        role: String(row.role),
      })),
    };
  }

  async removeGroupMember(actor: UserRecord, groupId: string, userId: string) {
    const group = await this.groupRow(actor, groupId);
    this.assertGroupBoss(actor, group);
    if (!userId || userId === actor.id) throw new BadRequestException('Use leave to exit the group.');
    const [result] = await db.query<ResultSetHeader>(
      'DELETE FROM chat_group_members WHERE groupId = ? AND userId = ?',
      [groupId, userId],
    );
    if (!result.affectedRows) throw new NotFoundException('Member not found.');
    const actorName = `${actor.firstName} ${actor.lastName}`.trim() || 'Someone';
    const chat = await this.postGroupNotice(actor, groupId, `${actorName} removed ${await this.personName(userId)}`);
    return { message: 'Member removed.', companyId: actor.companyId || '', memberIds: [...new Set([userId, ...chat.memberIds])], chat };
  }

  async leaveGroup(actor: UserRecord, groupId: string) {
    await this.assertGroupMember(actor, groupId);
    const memberIds = await this.groupMemberIds(groupId);
    const actorName = `${actor.firstName} ${actor.lastName}`.trim() || 'Someone';
    const chat = await this.postGroupNotice(actor, groupId, `${actorName} left`);
    await db.query('DELETE FROM chat_group_members WHERE groupId = ? AND userId = ?', [groupId, actor.id]);
    const [left] = await db.query<RowDataPacket[]>('SELECT COUNT(*) AS total FROM chat_group_members WHERE groupId = ?', [groupId]);
    if (Number(left[0]?.total || 0) === 0) {
      await db.query('DELETE FROM chat_group_messages WHERE groupId = ? AND companyId = ?', [groupId, actor.companyId]);
      await db.query('DELETE FROM chat_groups WHERE id = ? AND companyId = ?', [groupId, actor.companyId]);
      return { message: 'You left the group.', companyId: actor.companyId || '', memberIds, chat: null };
    }
    return { message: 'You left the group.', companyId: actor.companyId || '', memberIds, chat: { ...chat, memberIds } };
  }

  async deleteGroup(actor: UserRecord, groupId: string) {
    const group = await this.groupRow(actor, groupId);
    this.assertGroupBoss(actor, group);
    const memberIds = await this.groupMemberIds(groupId);
    await db.query('DELETE FROM chat_group_messages WHERE groupId = ? AND companyId = ?', [groupId, actor.companyId]);
    await db.query('DELETE FROM chat_group_members WHERE groupId = ?', [groupId]);
    await db.query('DELETE FROM chat_groups WHERE id = ? AND companyId = ?', [groupId, actor.companyId]);
    return { message: 'Group deleted.', companyId: actor.companyId || '', memberIds };
  }

  async clearGroupMessages(actor: UserRecord, groupId: string) {
    await this.assertGroupMember(actor, groupId);
    const memberIds = await this.groupMemberIds(groupId);
    await db.query('DELETE FROM chat_group_messages WHERE groupId = ? AND companyId = ?', [groupId, actor.companyId]);
    return { message: 'Group chat cleared.', companyId: actor.companyId || '', groupId, memberIds };
  }

  async listGroupMessages(actor: UserRecord, groupId: string, page = 1, limit = 50) {
    await this.assertGroupMember(actor, groupId);
    const safeLimit = Math.min(50, Math.max(1, limit));
    const offset = (Math.max(1, page) - 1) * safeLimit;
    const [rows] = await db.query<MessageRow[]>(
      `SELECT m.id, m.senderId AS userId, u.firstName, u.lastName, m.text, m.attachmentJson, m.createdAt
       FROM chat_group_messages m
       JOIN users u ON u.id = m.senderId
       WHERE m.groupId = ? AND m.companyId = ?
       ORDER BY m.createdAt DESC
       LIMIT ? OFFSET ?`,
      [groupId, actor.companyId, safeLimit, offset],
    );
    return {
      data: rows.map((row) => toStaffMessage({ ...row, employeeId: groupId, companyId: actor.companyId || '', readAt: null } as MessageRow)).reverse(),
    };
  }

  async sendGroup(actor: UserRecord, groupId: string, text: string, rawAttachment?: unknown) {
    await this.assertGroupMember(actor, groupId);
    const clean = text.trim();
    const attachment = await this.prepareAttachment(rawAttachment);
    if (!clean && !attachment) throw new BadRequestException('Message text or attachment is required.');
    if (clean.length > 2000) throw new BadRequestException('text must be 2000 characters or less.');
    const id = crypto.randomUUID();
    const createdAt = new Date();
    await db.query(
      'INSERT INTO chat_group_messages (id, companyId, groupId, senderId, text, attachmentJson, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, actor.companyId, groupId, actor.id, clean, attachment ? JSON.stringify(attachment) : null, createdAt],
    );
    const [members] = await db.query<RowDataPacket[]>('SELECT userId FROM chat_group_members WHERE groupId = ?', [groupId]);
    return {
      id,
      groupId,
      companyId: actor.companyId || '',
      userId: actor.id,
      userName: `${actor.firstName} ${actor.lastName}`.trim(),
      text: clean,
      ...(attachment ? { attachment } : {}),
      createdAt: createdAt.toISOString(),
      readAt: null,
      memberIds: members.map((row) => String(row.userId)),
    };
  }

  private async prepareAttachment(raw: unknown): Promise<ChatMediaAttachment | null> {
    if (!raw || typeof raw !== 'object') return null;
    const item = raw as Record<string, unknown>;
    const type = String(item.type || '').trim().toLowerCase();
    if (type !== 'image' && type !== 'audio') {
      throw new BadRequestException('Only image and voice attachments are allowed in chat.');
    }
    const rawUrl = String(item.url || '').trim();
    if (!rawUrl) throw new BadRequestException('Attachment url is required.');
    let finalUrl = rawUrl;
    if (rawUrl.startsWith('data:')) {
      if (!this.cloudinary) throw new BadRequestException('File storage is not configured.');
      finalUrl = await this.cloudinary.uploadChatMedia(rawUrl, type);
    } else if (!/^https?:\/\//i.test(rawUrl)) {
      throw new BadRequestException('Invalid attachment url.');
    }
    const durationNum = Number(item.duration);
    return {
      id: String(item.id || crypto.randomUUID()),
      name: String(item.name || (type === 'image' ? 'image.jpg' : 'voice-note.webm')).slice(0, 180),
      size: String(item.size || ''),
      type,
      url: finalUrl,
      mimeType: item.mimeType ? String(item.mimeType).slice(0, 80) : undefined,
      ...(Number.isFinite(durationNum) && durationNum >= 0 ? { duration: Math.round(durationNum) } : {}),
    };
  }

  private async personName(userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT firstName, lastName FROM users WHERE id = ? LIMIT 1',
      [userId],
    );
    return `${rows[0]?.firstName || ''} ${rows[0]?.lastName || ''}`.trim() || 'Someone';
  }

  private async postGroupNotice(actor: UserRecord, groupId: string, text: string) {
    const id = crypto.randomUUID();
    const createdAt = new Date();
    await db.query(
      'INSERT INTO chat_group_messages (id, companyId, groupId, senderId, text, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
      [id, actor.companyId, groupId, actor.id, `system:${text}`, createdAt],
    );
    return {
      id,
      groupId,
      companyId: actor.companyId || '',
      userId: actor.id,
      userName: `${actor.firstName} ${actor.lastName}`.trim(),
      text: `system:${text}`,
      createdAt: createdAt.toISOString(),
      readAt: null,
      memberIds: await this.groupMemberIds(groupId),
    };
  }

  private isGroupBoss(actor: UserRecord, group: RowDataPacket) {
    return String(actor.role) === 'ADMIN' || String(group.createdBy || '') === actor.id;
  }

  private assertGroupBoss(actor: UserRecord, group: RowDataPacket) {
    if (!this.isGroupBoss(actor, group)) throw new ForbiddenException('Only the group creator or Admin can do this.');
  }

  private async groupRow(actor: UserRecord, groupId: string) {
    this.assertCompany(actor);
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT id, name, avatarUrl, createdBy, companyId FROM chat_groups WHERE id = ? AND companyId = ? LIMIT 1',
      [groupId, actor.companyId],
    );
    if (!rows[0]) throw new NotFoundException('Group not found.');
    return rows[0];
  }

  private async groupMemberIds(groupId: string) {
    const [rows] = await db.query<RowDataPacket[]>('SELECT userId FROM chat_group_members WHERE groupId = ?', [groupId]);
    return rows.map((row) => String(row.userId));
  }

  private assertOffice(actor: UserRecord) {
    this.assertCompany(actor);
    if (!this.canManageStaff(actor)) throw new ForbiddenException('Only Admin, HR, or Manager can manage groups.');
  }

  private async assertCompanyUser(actor: UserRecord, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT id, role FROM users WHERE id = ? AND companyId = ? AND status = ? LIMIT 1',
      [userId, actor.companyId, 'Active'],
    );
    if (!rows[0]) throw new NotFoundException('Member not found.');
    const allowed = String(actor.role) === 'ADMIN'
      ? ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']
      : ['ADMIN', 'HR', 'MANAGER'];
    if (!allowed.includes(String(rows[0].role))) {
      throw new BadRequestException('Only Admin can add an employee to a group.');
    }
  }

  private async assertGroupMember(actor: UserRecord, groupId: string) {
    this.assertCompany(actor);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT g.id
       FROM chat_groups g
       JOIN chat_group_members m ON m.groupId = g.id AND m.userId = ?
       WHERE g.id = ? AND g.companyId = ?
       LIMIT 1`,
      [actor.id, groupId, actor.companyId],
    );
    if (!rows[0]) throw new ForbiddenException('You are not in this group.');
  }

  async staffThreads(actor: UserRecord) {
    this.assertCompany(actor);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT s.employeeId, s.text AS lastMessage, s.createdAt AS lastMessageAt, u.firstName, u.lastName
       FROM staff_messages s
       JOIN users u ON u.id = s.userId
       JOIN (
         SELECT employeeId, MAX(createdAt) AS createdAt
         FROM staff_messages
         WHERE companyId = ?
         GROUP BY employeeId
       ) latest ON latest.employeeId = s.employeeId AND latest.createdAt = s.createdAt
       WHERE s.companyId = ?`,
      [actor.companyId, actor.companyId],
    );
    const mine = this.canManageStaff(actor) ? rows : rows.filter((row) => String(row.employeeId) === actor.id);
    return {
      data: mine.map((row) => ({
        employeeId: String(row.employeeId),
        lastMessage: String(row.lastMessage || ''),
        lastMessageAt: row.lastMessageAt ? new Date(row.lastMessageAt).toISOString() : '',
        userName: `${row.firstName || ''} ${row.lastName || ''}`.trim(),
      })),
    };
  }

  async listStaff(actor: UserRecord, employeeId: string, page = 1, limit = 50) {
    await this.assertStaff(actor, employeeId);
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(50, Math.max(1, limit));
    const offset = (safePage - 1) * safeLimit;
    const [rows] = await db.query<MessageRow[]>(
      `SELECT m.id, m.employeeId, m.userId, u.firstName, u.lastName, m.text, m.createdAt, m.readAt
       FROM staff_messages m
       JOIN users u ON u.id = m.userId
       WHERE m.companyId = ? AND m.employeeId = ?
       ORDER BY m.createdAt DESC
       LIMIT ? OFFSET ?`,
      [actor.companyId, employeeId, safeLimit, offset],
    );
    return { data: rows.map(toStaffMessage).reverse(), page: safePage, limit: safeLimit };
  }

  async sendStaff(actor: UserRecord, employeeId: string, text: string) {
    await this.assertStaff(actor, employeeId);
    const clean = text.trim();
    if (!clean) throw new BadRequestException('text is required.');
    if (clean.length > 2000) throw new BadRequestException('text must be 2000 characters or less.');
    const id = crypto.randomUUID();
    const createdAt = new Date();
    await db.query(
      'INSERT INTO staff_messages (id, companyId, employeeId, userId, text, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
      [id, actor.companyId, employeeId, actor.id, clean, createdAt],
    );
    return toStaffMessage({
      id,
      employeeId,
      userId: actor.id,
      firstName: actor.firstName,
      lastName: actor.lastName,
      text: clean,
      createdAt,
      companyId: actor.companyId,
      readAt: null,
    } as MessageRow);
  }

  async markStaffRead(actor: UserRecord, employeeId: string) {
    await this.assertStaff(actor, employeeId);
    const readAt = new Date();
    const [result] = await db.query<ResultSetHeader>(
      'UPDATE staff_messages SET readAt = ? WHERE companyId = ? AND employeeId = ? AND userId <> ? AND readAt IS NULL',
      [readAt, actor.companyId, employeeId, actor.id],
    );
    if (!result.affectedRows) return null;
    return {
      employeeId,
      companyId: actor.companyId || '',
      readerId: actor.id,
      readAt: readAt.toISOString(),
    };
  }

  private assertCompany(actor: UserRecord) {
    if (actor.status !== 'Active') throw new ForbiddenException('Inactive users cannot use chat.');
    if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
  }

  private canManageStaff(actor: UserRecord) {
    return hasPermission(actor.role, 'users.manage') || hasPermission(actor.role, 'company.manage');
  }

  private async assertStaff(actor: UserRecord, employeeId: string) {
    this.assertCompany(actor);
    if (!employeeId) throw new BadRequestException('employee is required.');
    if (actor.id === employeeId) return;
    if (!this.canManageStaff(actor)) throw new ForbiddenException('You can only open your own chat.');
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT id FROM users WHERE id = ? AND companyId = ? AND status = ? LIMIT 1',
      [employeeId, actor.companyId, 'Active'],
    );
    if (!rows[0]) throw new NotFoundException('Employee not found.');
  }
}

function toMessage(row: MessageRow): TeamChatMessage {
  return {
    id: row.id,
    teamId: row.teamId,
    userId: row.userId,
    userName: `${row.firstName} ${row.lastName}`.trim(),
    text: row.text,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function parseAttachmentJson(raw?: string | null): ChatMediaAttachment | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && (parsed.type === 'image' || parsed.type === 'audio') && parsed.url) {
      return parsed as ChatMediaAttachment;
    }
  } catch {
    // ignore malformed json
  }
  return null;
}

function toStaffMessage(row: MessageRow) {
  const attachment = parseAttachmentJson(row.attachmentJson);
  return {
    id: row.id,
    employeeId: row.employeeId,
    companyId: row.companyId,
    userId: row.userId,
    userName: `${row.firstName} ${row.lastName}`.trim(),
    text: row.text,
    ...(attachment ? { attachment } : {}),
    createdAt: new Date(row.createdAt).toISOString(),
    readAt: row.readAt ? new Date(row.readAt).toISOString() : null,
  };
}
