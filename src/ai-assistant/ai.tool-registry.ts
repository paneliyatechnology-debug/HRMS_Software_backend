import { forwardRef, Inject, Injectable } from '@nestjs/common';
import type { FunctionDeclaration } from '@google/genai';
import { AttendanceService } from '../attendance/attendance.service.js';
import { LeaveService } from '../leave/leave.service.js';
import { TeamChatGateway } from '../chat/chat.gateway.js';
import { ChatService } from '../chat/chat.service.js';
import { NoticeService } from '../notice/notice.service.js';
import { PayrollPdfService } from '../payroll/payroll-pdf.service.js';
import { PayrollService } from '../payroll/payroll.service.js';
import { RecruitmentService } from '../recruitment/recruitment.service.js';
import { ResignationService } from '../resignation/resignation.service.js';
import { MailService } from '../service/mail.service.js';
import { UserService } from '../user/user.service.js';
import type { AiReportAttachment, AiToolContext, AiToolDefinition } from './ai.model.js';
import { AiAuditService } from './ai-audit.service.js';
import { AiReportService } from './ai-report.service.js';
import { buildAttendanceTools } from './tools/attendance.tool.js';
import { buildCompanyTools } from './tools/company.tool.js';
import { buildEmployeeTools } from './tools/employee.tool.js';
import { buildLeaveTools } from './tools/leave.tool.js';
import { buildPayrollTools } from './tools/payroll.tool.js';
import { buildReportTools } from './tools/report.tool.js';
import { buildRequestTools } from './tools/request.tool.js';
import { buildRoleActionTools } from './tools/role-actions.tool.js';

const SENSITIVE_KEY_RE = /bank|accountNo|accountNumber|ifsc|panNumber|aadhaar|ssn|password|token|secret|faceDescriptor|descriptor/i;

export function sanitizeToolResultForLlm(value: unknown, depth = 0): unknown {
  if (depth > 5 || value == null) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeToolResultForLlm(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeToolResultForLlm(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

@Injectable()
export class AiToolRegistry {
  private readonly tools: Map<string, AiToolDefinition>;

  constructor(
    attendance: AttendanceService,
    payroll: PayrollService,
    payrollPdf: PayrollPdfService,
    leaves: LeaveService,
    resignations: ResignationService,
    notices: NoticeService,
    recruitment: RecruitmentService,
    users: UserService,
    mail: MailService,
    @Inject(forwardRef(() => TeamChatGateway)) gateway: any,
    @Inject(forwardRef(() => ChatService)) teamChat: any,
    reports: AiReportService,
    private readonly audit: AiAuditService,
  ) {
    const all: AiToolDefinition[] = [
      ...buildEmployeeTools(),
      ...buildAttendanceTools(attendance),
      ...buildPayrollTools(payroll),
      ...buildLeaveTools(leaves),
      ...buildCompanyTools(attendance),
      ...buildReportTools(reports, payroll, payrollPdf, leaves),
      ...buildRequestTools(leaves, resignations, notices, gateway),
      ...buildRoleActionTools({ users, mail, leaves, attendance, resignations, recruitment, gateway, teamChat }),
    ];
    this.tools = new Map(all.map((t) => [t.name, t]));
  }

  getPermittedNames(ctx: AiToolContext): string[] {
    const out: string[] = [];
    for (const tool of this.tools.values()) {
      if (tool.isPermitted(ctx)) out.push(tool.name);
    }
    return out;
  }

  getPermittedDeclarations(ctx: AiToolContext): FunctionDeclaration[] {
    const out: FunctionDeclaration[] = [];
    for (const tool of this.tools.values()) {
      if (tool.isPermitted(ctx)) {
        out.push({
          name: tool.name,
          description: tool.description,
          parametersJsonSchema: tool.parameters,
        });
      }
    }
    return out;
  }

  async executeTool(
    ctx: AiToolContext,
    name: string,
    rawArgs: Record<string, unknown> | string | undefined,
  ): Promise<{ result: unknown; attachment?: AiReportAttachment }> {
    const started = Date.now();
    let args: Record<string, unknown> = {};
    if (typeof rawArgs === 'string') {
      try {
        args = JSON.parse(rawArgs);
      } catch {
        args = {};
      }
    } else if (rawArgs && typeof rawArgs === 'object') {
      args = rawArgs;
    }

    const tool = this.tools.get(name);
    if (!tool) {
      await this.audit.logToolAudit({
        userId: ctx.actor.id,
        companyId: ctx.companyId,
        conversationId: ctx.conversationId,
        toolName: name,
        parameters: args,
        status: 'error',
        executionTimeMs: Date.now() - started,
      });
      return { result: { error: `Unknown tool: ${name}` } };
    }

    if (!tool.isPermitted(ctx)) {
      await this.audit.logToolAudit({
        userId: ctx.actor.id,
        companyId: ctx.companyId,
        conversationId: ctx.conversationId,
        toolName: name,
        parameters: args,
        status: 'denied',
        executionTimeMs: Date.now() - started,
      });
      return { result: { error: 'Access denied: you do not have permission for this operation.' } };
    }

    try {
      const result = (await tool.execute(ctx, args)) as Record<string, unknown> | null;
      await this.audit.logToolAudit({
        userId: ctx.actor.id,
        companyId: ctx.companyId,
        conversationId: ctx.conversationId,
        toolName: name,
        parameters: args,
        status: 'success',
        executionTimeMs: Date.now() - started,
      });
      const attachment = result && typeof result === 'object' && 'attachment' in result
        ? (result.attachment as AiReportAttachment)
        : undefined;
      return { result, attachment };
    } catch (err: any) {
      await this.audit.logToolAudit({
        userId: ctx.actor.id,
        companyId: ctx.companyId,
        conversationId: ctx.conversationId,
        toolName: name,
        parameters: args,
        status: err?.status === 403 ? 'denied' : 'error',
        executionTimeMs: Date.now() - started,
      });
      return { result: { error: err?.message || 'Tool execution failed.' } };
    }
  }
}
