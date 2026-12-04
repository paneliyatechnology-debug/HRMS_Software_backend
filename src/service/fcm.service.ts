import { Injectable } from '@nestjs/common';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging, type Messaging } from 'firebase-admin/messaging';
import { randomUUID } from 'node:crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';

@Injectable()
export class FcmService {
  private getMessagingClient(): Messaging | null {
    const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
    const rawKey = process.env.FIREBASE_PRIVATE_KEY?.trim();
    if (!projectId || !clientEmail || !rawKey) return null;

    if (!getApps().length) {
      initializeApp({
        credential: cert({
          projectId,
          clientEmail,
          privateKey: rawKey.replace(/\\n/g, '\n'),
        }),
      });
    }
    return getMessaging();
  }

  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS fcm_tokens (
        id VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NULL,
        token VARCHAR(512) NOT NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_fcm_token (token),
        KEY idx_fcm_user (userId)
      )
    `);
  }

  async saveToken(userId: string, companyId: string | null, token: string) {
    const clean = token.trim();
    if (!clean) return { saved: false };
    const now = new Date();
    const id = randomUUID();
    await db.query<ResultSetHeader>(
      `INSERT INTO fcm_tokens (id, userId, companyId, token, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE userId = VALUES(userId), companyId = VALUES(companyId), updatedAt = VALUES(updatedAt)`,
      [id, userId, companyId, clean, now, now],
    );
    return { saved: true };
  }

  async removeToken(userId: string, token?: string) {
    const clean = token?.trim();
    if (clean) {
      await db.query('DELETE FROM fcm_tokens WHERE userId = ? AND token = ?', [userId, clean]);
    } else {
      await db.query('DELETE FROM fcm_tokens WHERE userId = ?', [userId]);
    }
    return { removed: true };
  }

  async sendToUsers(
    userIds: string[],
    payload: { id?: string; title: string; body: string; module?: string; url?: string },
  ) {
    const ids = [...new Set(userIds.filter(Boolean))];
    if (!ids.length) return;
    const messaging = this.getMessagingClient();
    if (!messaging) return;

    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT token FROM fcm_tokens WHERE userId IN (${ids.map(() => '?').join(',')})`,
      ids,
    );
    const tokens = [...new Set(rows.map((r) => String(r.token || '')).filter(Boolean))];
    if (!tokens.length) return;

    const moduleName = payload.module || 'notifications';
    const url = payload.url || `/${moduleName.replace(/^\/+/, '')}`;
    const response = await messaging.sendEachForMulticast({
      tokens,
      notification: {
        title: payload.title,
        body: payload.body,
      },
      data: {
        id: payload.id || '',
        title: payload.title,
        body: payload.body,
        module: moduleName,
        url,
      },
      webpush: {
        headers: payload.id?.startsWith('call-') ? { Urgency: 'high' } : undefined,
        fcmOptions: { link: url },
      },
    });

    const invalidTokens: string[] = [];
    response.responses.forEach((res, idx) => {
      if (!res.success) {
        const code = res.error?.code || '';
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token'
        ) {
          invalidTokens.push(tokens[idx]);
        }
      }
    });
    if (invalidTokens.length) {
      await db.query(
        `DELETE FROM fcm_tokens WHERE token IN (${invalidTokens.map(() => '?').join(',')})`,
        invalidTokens,
      );
    }
  }
}
