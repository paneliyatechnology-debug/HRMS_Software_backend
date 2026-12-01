import type { UserRecord } from '../user/user.model.js';

export type AiMessageRole = 'user' | 'assistant' | 'system' | 'tool';

export interface AiReportAttachment {
  id: string;
  fileName: string;
  fileType: 'pdf' | 'xlsx';
  fileSize: number;
  downloadUrl: string;
  expiresAt: string;
}

export interface AiConversationRecord {
  id: string;
  userId: string;
  companyId: string | null;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiMessageRecord {
  id: string;
  conversationId: string;
  role: AiMessageRole;
  content: string;
  status: 'streaming' | 'completed' | 'error' | 'cancelled';
  attachments: AiReportAttachment[];
  createdAt: string;
}

export interface AiToolContext {
  actor: UserRecord;
  companyId: string | null;
  roleUpper: string;
  managedTeamUserIds: string[];
  conversationId: string;
  messageId: string;
}

export interface AiToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string; enum?: string[] }>;
    required?: string[];
  };
  isPermitted: (ctx: AiToolContext) => boolean;
  execute: (ctx: AiToolContext, args: Record<string, unknown>) => Promise<unknown>;
}

export interface AiHealthStatus {
  enabled: boolean;
  online: boolean;
  provider: 'gemini';
  model: string;
  modelAvailable: boolean;
  error?: string;
}
