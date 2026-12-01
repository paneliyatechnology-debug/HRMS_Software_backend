import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import type { AiConversationRecord, AiMessageRecord, AiMessageRole, AiReportAttachment } from './ai.model.js';
import { sanitizeForAudit } from './ai.validation.js';

@Injectable()
export class AiAuditService {
  private tablesReady = false;

  async ensureTable() {
    if (this.tablesReady) return;
    await db.query(`
      CREATE TABLE IF NOT EXISTS ai_conversations (
        id VARCHAR(36) NOT NULL,
        user_id VARCHAR(36) NOT NULL,
        company_id VARCHAR(36) NULL,
        title VARCHAR(180) NOT NULL,
        created_at DATETIME NOT NULL,
        updated_at DATETIME NOT NULL,
        deleted_at DATETIME NULL,
        PRIMARY KEY (id),
        INDEX idx_ai_conv_user (user_id, company_id, deleted_at, updated_at)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS ai_messages (
        id VARCHAR(36) NOT NULL,
        conversation_id VARCHAR(36) NOT NULL,
        role ENUM('user','assistant','system','tool') NOT NULL,
        content MEDIUMTEXT NOT NULL,
        status VARCHAR(24) NOT NULL DEFAULT 'completed',
        metadata LONGTEXT NULL,
        created_at DATETIME NOT NULL,
        PRIMARY KEY (id),
        INDEX idx_ai_msg_conv (conversation_id, created_at),
        CONSTRAINT fk_ai_msg_conv FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS ai_generated_reports (
        id VARCHAR(36) NOT NULL,
        conversation_id VARCHAR(36) NOT NULL,
        message_id VARCHAR(36) NOT NULL,
        user_id VARCHAR(36) NOT NULL,
        company_id VARCHAR(36) NOT NULL,
        report_type VARCHAR(64) NOT NULL,
        file_name VARCHAR(255) NOT NULL,
        storage_path VARCHAR(500) NOT NULL,
        file_size BIGINT NOT NULL DEFAULT 0,
        expires_at DATETIME NOT NULL,
        created_at DATETIME NOT NULL,
        PRIMARY KEY (id),
        INDEX idx_ai_rep_owner (user_id, company_id, expires_at),
        CONSTRAINT fk_ai_rep_conv FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS ai_audit_logs (
        id VARCHAR(36) NOT NULL,
        user_id VARCHAR(36) NOT NULL,
        company_id VARCHAR(36) NULL,
        conversation_id VARCHAR(36) NOT NULL,
        tool_name VARCHAR(80) NOT NULL,
        sanitized_parameters TEXT NULL,
        execution_status VARCHAR(24) NOT NULL,
        execution_time INT NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL,
        PRIMARY KEY (id),
        INDEX idx_ai_audit_user (user_id, company_id, created_at)
      )
    `);
    this.tablesReady = true;
  }

  async createConversation(userId: string, companyId: string | null, title = 'New Chat'): Promise<AiConversationRecord> {
    await this.ensureTable();
    const id = randomUUID();
    const now = new Date();
    const cleanTitle = String(title || 'New Chat').trim().slice(0, 180) || 'New Chat';
    await db.query(
      'INSERT INTO ai_conversations (id, user_id, company_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, userId, companyId, cleanTitle, now, now],
    );
    return {
      id,
      userId,
      companyId,
      title: cleanTitle,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
  }

  async listConversations(userId: string, companyId: string | null): Promise<AiConversationRecord[]> {
    await this.ensureTable();
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, user_id, company_id, title, created_at, updated_at
       FROM ai_conversations
       WHERE user_id = ? AND (company_id <=> ?) AND deleted_at IS NULL
       ORDER BY updated_at DESC
       LIMIT 50`,
      [userId, companyId],
    );
    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      companyId: r.company_id ? String(r.company_id) : null,
      title: String(r.title),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  async getConversation(id: string, userId: string, companyId: string | null): Promise<AiConversationRecord | null> {
    await this.ensureTable();
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, user_id, company_id, title, created_at, updated_at
       FROM ai_conversations
       WHERE id = ? AND user_id = ? AND (company_id <=> ?) AND deleted_at IS NULL
       LIMIT 1`,
      [id, userId, companyId],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      userId: String(r.user_id),
      companyId: r.company_id ? String(r.company_id) : null,
      title: String(r.title),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  }

  async renameConversation(id: string, userId: string, companyId: string | null, title: string) {
    await this.ensureTable();
    const clean = String(title || '').trim().slice(0, 180);
    if (!clean) return false;
    const [res]: any = await db.query(
      'UPDATE ai_conversations SET title = ?, updated_at = ? WHERE id = ? AND user_id = ? AND (company_id <=> ?) AND deleted_at IS NULL',
      [clean, new Date(), id, userId, companyId],
    );
    return Number(res?.affectedRows || 0) > 0;
  }

  async deleteConversation(id: string, userId: string, companyId: string | null) {
    await this.ensureTable();
    const [res]: any = await db.query(
      'UPDATE ai_conversations SET deleted_at = ? WHERE id = ? AND user_id = ? AND (company_id <=> ?) AND deleted_at IS NULL',
      [new Date(), id, userId, companyId],
    );
    return Number(res?.affectedRows || 0) > 0;
  }

  async listMessages(conversationId: string, limit = 30): Promise<AiMessageRecord[]> {
    await this.ensureTable();
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, conversation_id, role, content, status, metadata, created_at
       FROM ai_messages
       WHERE conversation_id = ?
       ORDER BY created_at ASC
       LIMIT ?`,
      [conversationId, limit],
    );
    return rows.map((r) => {
      let attachments: AiReportAttachment[] = [];
      if (r.metadata) {
        try {
          const parsed = JSON.parse(String(r.metadata));
          if (Array.isArray(parsed?.attachments)) attachments = parsed.attachments;
        } catch {
          // ignore
        }
      }
      return {
        id: String(r.id),
        conversationId: String(r.conversation_id),
        role: r.role as AiMessageRole,
        content: String(r.content || ''),
        status: (r.status || 'completed') as AiMessageRecord['status'],
        attachments,
        createdAt: new Date(r.created_at).toISOString(),
      };
    });
  }

  async addMessage(
    conversationId: string,
    role: AiMessageRole,
    content: string,
    status: AiMessageRecord['status'] = 'completed',
    attachments: AiReportAttachment[] = [],
  ): Promise<AiMessageRecord> {
    await this.ensureTable();
    const id = randomUUID();
    const now = new Date();
    const metadata = attachments.length ? JSON.stringify({ attachments }) : null;
    await db.query(
      'INSERT INTO ai_messages (id, conversation_id, role, content, status, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, conversationId, role, content, status, metadata, now],
    );
    await db.query('UPDATE ai_conversations SET updated_at = ? WHERE id = ?', [now, conversationId]);
    return {
      id,
      conversationId,
      role,
      content,
      status,
      attachments,
      createdAt: now.toISOString(),
    };
  }

  async logToolAudit(input: {
    userId: string;
    companyId: string | null;
    conversationId: string;
    toolName: string;
    parameters: unknown;
    status: 'success' | 'denied' | 'error';
    executionTimeMs: number;
  }) {
    try {
      await this.ensureTable();
      await db.query(
        `INSERT INTO ai_audit_logs
         (id, user_id, company_id, conversation_id, tool_name, sanitized_parameters, execution_status, execution_time, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          randomUUID(),
          input.userId,
          input.companyId,
          input.conversationId,
          input.toolName,
          JSON.stringify(sanitizeForAudit(input.parameters)),
          input.status,
          Math.max(0, Math.round(input.executionTimeMs)),
          new Date(),
        ],
      );
    } catch {
      // audit logging should never crash request flow
    }
  }
}
