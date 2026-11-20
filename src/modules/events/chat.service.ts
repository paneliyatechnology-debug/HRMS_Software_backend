import { Injectable, Logger } from '@nestjs/common';
import { getMysqlPool } from '../../database/mysql-sync.js';
import type { Pool } from 'mysql2/promise';

export interface StoredChatMessage {
  id: string;
  companyId?: string | null;
  companyCode?: string | null;
  conversationId: string;
  senderId: string;
  senderName?: string;
  senderRole?: string;
  recipientId?: string;
  recipientName?: string;
  content?: string;
  attachments?: any;
  timestamp?: string;
  status?: string;
  isEdited?: boolean;
  editedAt?: string | null;
  isDeleted?: boolean;
}

const ADMIN_CHAT_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'HR', 'HR_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN']);

export function isChatAdminRole(role?: string | null): boolean {
  return ADMIN_CHAT_ROLES.has(String(role || '').toUpperCase());
}

export function chatActorId(user: { id?: string; employeeId?: string; role?: string } | null | undefined): string {
  if (isChatAdminRole(user?.role)) return 'company-admin';
  return user?.employeeId || user?.id || '';
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);
  private pool: Pool | null = null;

  private async db(): Promise<Pool> {
    if (!this.pool) this.pool = await getMysqlPool();
    return this.pool;
  }

  async saveMessage(message: StoredChatMessage): Promise<void> {
    if (!message?.id || !message.conversationId || !message.senderId) return;
    try {
      const pool = await this.db();
      await pool.query(
        `INSERT INTO chat_messages
          (id, companyId, companyCode, conversationId, senderId, senderName, senderRole, recipientId, recipientName, content, attachments, timestamp, status, isEdited, editedAt, isDeleted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON DUPLICATE KEY UPDATE
          content = VALUES(content),
          senderName = VALUES(senderName),
          recipientName = VALUES(recipientName),
          status = IF(status = 'read', status, VALUES(status)),
          isDeleted = 0`,
        [
          message.id,
          message.companyId || null,
          message.companyCode || null,
          message.conversationId,
          message.senderId,
          message.senderName || '',
          message.senderRole || 'employee',
          message.recipientId || '',
          message.recipientName || '',
          String(message.content || '').slice(0, 5000),
          message.attachments ? JSON.stringify(message.attachments) : null,
          message.timestamp || new Date().toISOString(),
          message.status || 'delivered',
          message.isEdited ? 1 : 0,
          message.editedAt || null,
        ],
      );
    } catch (err) {
      this.logger.warn(`Could not save chat message ${message.id}: ${(err as Error).message}`);
    }
  }

  async editMessage(messageId: string, content: string, editedAt: string): Promise<void> {
    try {
      const pool = await this.db();
      await pool.query(
        `UPDATE chat_messages SET content = ?, isEdited = 1, editedAt = ? WHERE id = ? AND isDeleted = 0`,
        [String(content || '').slice(0, 5000), editedAt, messageId],
      );
    } catch (err) {
      this.logger.warn(`Could not edit chat message ${messageId}: ${(err as Error).message}`);
    }
  }

  async markConversationRead(conversationId: string, readerId: string): Promise<void> {
    if (!conversationId || !readerId) return;
    try {
      const pool = await this.db();
      await pool.query(
        `UPDATE chat_messages
         SET status = 'read'
         WHERE conversationId = ? AND senderId <> ? AND isDeleted = 0 AND status <> 'read'`,
        [conversationId, readerId],
      );
    } catch (err) {
      this.logger.warn(`Could not mark chat read ${conversationId}: ${(err as Error).message}`);
    }
  }

  async deleteMessage(messageId: string): Promise<void> {
    try {
      const pool = await this.db();
      await pool.query(`UPDATE chat_messages SET isDeleted = 1 WHERE id = ?`, [messageId]);
    } catch (err) {
      this.logger.warn(`Could not delete chat message ${messageId}: ${(err as Error).message}`);
    }
  }

  async listForUser(user: any): Promise<StoredChatMessage[]> {
    const companyId = user?.companyId || '';
    const actorId = chatActorId(user);
    const selfIds = [user?.id, user?.employeeId, actorId].filter(Boolean);
    const admin = isChatAdminRole(user?.role);
    try {
      const pool = await this.db();
      const [rows]: any = await pool.query(
        `SELECT * FROM chat_messages
         WHERE isDeleted = 0
           AND (companyId = ? OR companyId IS NULL OR companyId = '')
         ORDER BY timestamp ASC
         LIMIT 1000`,
        [companyId],
      );
      const visible = (rows || []).filter((row: any) => {
        if (admin) return true;
        if (row.conversationId === 'conv-general' || row.recipientId === 'all') return true;
        return selfIds.includes(row.senderId) || selfIds.includes(row.recipientId);
      });
      return visible.map((row: any) => this.mapRow(row));
    } catch (err) {
      this.logger.warn(`Could not list chat messages: ${(err as Error).message}`);
      return [];
    }
  }

  private mapRow(row: any): StoredChatMessage {
    let attachments: any = undefined;
    if (row.attachments) {
      try {
        attachments = typeof row.attachments === 'string' ? JSON.parse(row.attachments) : row.attachments;
      } catch {
        attachments = undefined;
      }
    }
    return {
      id: row.id,
      companyId: row.companyId,
      companyCode: row.companyCode,
      conversationId: row.conversationId,
      senderId: row.senderId,
      senderName: row.senderName || '',
      senderRole: row.senderRole === 'admin' ? 'admin' : 'employee',
      recipientId: row.recipientId || '',
      recipientName: row.recipientName || '',
      content: row.content || '',
      attachments,
      timestamp: row.timestamp,
      status: row.status || 'delivered',
      isEdited: row.isEdited === 1 || row.isEdited === true,
      editedAt: row.editedAt || null,
      isDeleted: false,
    };
  }
}
