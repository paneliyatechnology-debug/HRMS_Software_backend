import { BadRequestException, ForbiddenException, forwardRef, HttpException, HttpStatus, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Content } from '@google/genai';
import type { RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import type { UserRecord } from '../user/user.model.js';
import type { AiReportAttachment, AiToolContext } from './ai.model.js';
import { AiAuditService } from './ai-audit.service.js';
import { loadManagedTeamUserIds } from './ai.permissions.js';
import { buildSystemPrompt, getSuggestedQuestions } from './ai.prompts.js';
import { AiToolRegistry, sanitizeToolResultForLlm } from './ai.tool-registry.js';
import { checkPromptSafety } from './ai.validation.js';
import { GeminiProvider, GeminiQuotaError } from './providers/gemini.provider.js';

@Injectable()
export class AiService {
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly dailyUserUsage = new Map<string, number>();
  private activeCount = 0;

  constructor(
    private readonly gemini: GeminiProvider,
    private readonly audit: AiAuditService,
    @Inject(forwardRef(() => AiToolRegistry)) private readonly registry: any,
  ) {}

  async health() {
    return this.gemini.checkHealth(true);
  }

  private checkAndIncrementDailyLimit(userId: string) {
    const limit = Math.max(10, Number(process.env.AI_DAILY_USER_LIMIT || 100));
    const today = new Date().toISOString().slice(0, 10);
    const key = `${userId}:${today}`;
    const current = this.dailyUserUsage.get(key) || 0;
    if (current >= limit) {
      throw new HttpException(`Daily AI request limit (${limit}) reached. Please try again tomorrow.`, HttpStatus.TOO_MANY_REQUESTS);
    }
    this.dailyUserUsage.set(key, current + 1);
  }

  suggestions(actor: UserRecord) {
    return {
      role: String(actor.role || '').toUpperCase(),
      items: getSuggestedQuestions(String(actor.role || '').toUpperCase()),
    };
  }

  async listConversations(actor: UserRecord) {
    return this.audit.listConversations(actor.id, actor.companyId ?? null);
  }

  async createConversation(actor: UserRecord, title?: string) {
    return this.audit.createConversation(actor.id, actor.companyId ?? null, title || 'New Chat');
  }

  async getConversationWithMessages(actor: UserRecord, conversationId: string) {
    const conv = await this.audit.getConversation(conversationId, actor.id, actor.companyId ?? null);
    if (!conv) throw new NotFoundException('Conversation not found.');
    const messages = await this.audit.listMessages(conv.id, 60);
    return { conversation: conv, messages };
  }

  async renameConversation(actor: UserRecord, conversationId: string, title: string) {
    const ok = await this.audit.renameConversation(conversationId, actor.id, actor.companyId ?? null, title);
    if (!ok) throw new NotFoundException('Conversation not found.');
    return { updated: true };
  }

  async deleteConversation(actor: UserRecord, conversationId: string) {
    const ok = await this.audit.deleteConversation(conversationId, actor.id, actor.companyId ?? null);
    if (!ok) throw new NotFoundException('Conversation not found.');
    return { deleted: true };
  }

  cancelGeneration(actor: UserRecord, conversationId?: string) {
    const prefix = `${actor.id}:`;
    let cancelled = 0;
    for (const [key, ctrl] of this.activeControllers.entries()) {
      if (conversationId ? key === `${actor.id}:${conversationId}` : key.startsWith(prefix)) {
        ctrl.abort();
        this.activeControllers.delete(key);
        cancelled += 1;
      }
    }
    return { cancelled };
  }

  async processChat(
    actor: UserRecord,
    input: { conversationId?: string; message: string },
    callbacks?: {
      onMeta?: (data: { conversationId: string; userMessageId: string; assistantMessageId: string }) => void;
      onTool?: (toolName: string) => void;
      onToken?: (token: string) => void;
      onAttachment?: (att: AiReportAttachment) => void;
    },
  ) {
    const cleanPrompt = checkPromptSafety(input.message);
    const maxConcurrent = Math.max(1, Number(process.env.AI_MAX_CONCURRENT_REQUESTS) || 6);
    if (this.activeCount >= maxConcurrent) {
      throw new ServiceUnavailableException('AI Assistant is busy processing other requests. Please try again in a moment.');
    }

    if (!this.gemini.isEnabled()) throw new ForbiddenException('AI Assistant is disabled.');
    this.checkAndIncrementDailyLimit(actor.id);

    const companyId = actor.companyId ?? null;
    let conv = input.conversationId
      ? await this.audit.getConversation(input.conversationId, actor.id, companyId)
      : null;
    if (input.conversationId && !conv) {
      throw new NotFoundException('Conversation not found.');
    }
    if (!conv) {
      const autoTitle = cleanPrompt.slice(0, 56) + (cleanPrompt.length > 56 ? '...' : '');
      conv = await this.audit.createConversation(actor.id, companyId, autoTitle);
    }

    const history = await this.audit.listMessages(conv.id, 12);
    const userMsg = await this.audit.addMessage(conv.id, 'user', cleanPrompt, 'completed');
    const assistantMsgId = randomUUID();
    callbacks?.onMeta?.({ conversationId: conv.id, userMessageId: userMsg.id, assistantMessageId: assistantMsgId });

    const cancelKey = `${actor.id}:${conv.id}`;
    const controller = new AbortController();
    this.activeControllers.set(cancelKey, controller);
    this.activeCount += 1;

    const attachments: AiReportAttachment[] = [];

    try {
      const managedTeamUserIds = await loadManagedTeamUserIds(actor);
      const ctx: AiToolContext = {
        actor,
        companyId,
        roleUpper: String(actor.role || '').toUpperCase(),
        managedTeamUserIds,
        conversationId: conv.id,
        messageId: assistantMsgId,
      };
      const permittedDeclarations = this.registry.getPermittedDeclarations(ctx);
      const allPermittedNames = permittedDeclarations.map((t: { name?: string }) => t.name || '').filter(Boolean);

      // Ultra-fast deterministic RBAC tool path (< 50ms) before calling Gemini
      const fastResult = await this.tryFastToolDispatch(ctx, cleanPrompt, allPermittedNames, callbacks, attachments);
      let finalAnswer = fastResult || '';

      if (!finalAnswer) {
        const health = await this.gemini.checkHealth();
        if (!health.online || !health.modelAvailable) {
          throw new ServiceUnavailableException(health.error || 'Gemini AI service is currently unavailable.');
        }

        const contents: Content[] = [
          ...history
            .filter(
              (m) =>
                (m.role === 'user' || m.role === 'assistant') &&
                !m.content.startsWith('Error:') &&
                !m.content.startsWith('I could not generate a response'),
            )
            .slice(-10)
            .map((m) => ({
              role: m.role === 'assistant' ? 'model' : 'user',
              parts: [{ text: m.content }],
            })),
          { role: 'user', parts: [{ text: cleanPrompt }] },
        ];

        const systemInstruction = buildSystemPrompt(actor);

        try {
          let executedTools = 0;
          let lastToolResult: unknown = null;
          for (let round = 0; round < 5; round++) {
            const turn = await this.gemini.generateTurn({
              systemInstruction,
              contents,
              functionDeclarations: permittedDeclarations,
              onToken: (tok) => {
                finalAnswer += tok;
                callbacks?.onToken?.(tok);
              },
              signal: controller.signal,
            });

            if (!turn.functionCalls.length) {
              if (!finalAnswer && turn.text) {
                finalAnswer = turn.text;
              }
              break;
            }

            // Preserve model functionCall parts (including thoughtSignature if any)
            contents.push({
              role: 'model',
              parts: turn.modelParts.length
                ? turn.modelParts
                : turn.functionCalls.map((fc) => ({ functionCall: { id: fc.id, name: fc.name, args: fc.args } })),
            });

            const responseParts = [];
            for (const fc of turn.functionCalls) {
              callbacks?.onTool?.(fc.name);
              const exec = await this.registry.executeTool(ctx, fc.name, fc.args);
              executedTools += 1;
              lastToolResult = sanitizeToolResultForLlm(exec.result);
              if (exec.attachment) {
                attachments.push(exec.attachment);
                callbacks?.onAttachment?.(exec.attachment);
              }
              responseParts.push({
                functionResponse: {
                  id: fc.id,
                  name: fc.name,
                  response: { output: lastToolResult },
                },
              });
            }
            contents.push({ role: 'user', parts: responseParts });
          }

          if (!finalAnswer && executedTools > 0) {
            const summaryTurn = await this.gemini.generateTurn({
              systemInstruction,
              contents,
              functionDeclarations: [],
              onToken: (tok) => {
                finalAnswer += tok;
                callbacks?.onToken?.(tok);
              },
              signal: controller.signal,
            });
            if (!finalAnswer && summaryTurn.text) {
              finalAnswer = summaryTurn.text;
            }
            if (!finalAnswer && lastToolResult != null) {
              finalAnswer = `Here are the details:\n\n\`\`\`json\n${JSON.stringify(lastToolResult, null, 2)}\n\`\`\``;
              callbacks?.onToken?.(finalAnswer);
            }
          }
        } catch (geminiErr: any) {
          if (controller.signal.aborted) throw geminiErr;
          if (geminiErr instanceof GeminiQuotaError) {
            finalAnswer =
              'Gemini free-tier rate limit reached right now. Please wait a few seconds and try again, or ask directly for **My Attendance**, **My Salary Slip**, **My Leave Balance**, or **Attendance Excel/PDF**.';
            callbacks?.onToken?.(finalAnswer);
          } else if (!finalAnswer) {
            throw new ServiceUnavailableException(geminiErr?.message || 'Gemini AI request failed. Please try again.');
          }
        }
      } else if (callbacks?.onToken) {
        callbacks.onToken(finalAnswer);
      }

      if (!finalAnswer && controller.signal.aborted) {
        finalAnswer = 'Generation stopped by user.';
      } else if (!finalAnswer) {
        finalAnswer = 'I could not generate a response for that request. Please try rephrasing.';
      }

      const savedAssistant = await this.audit.addMessage(
        conv.id,
        'assistant',
        finalAnswer,
        controller.signal.aborted ? 'cancelled' : 'completed',
        attachments,
      );

      return {
        conversationId: conv.id,
        userMessage: userMsg,
        assistantMessage: savedAssistant,
        attachments,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        const saved = await this.audit.addMessage(conv.id, 'assistant', 'Generation cancelled.', 'cancelled', attachments);
        return { conversationId: conv.id, userMessage: userMsg, assistantMessage: saved, attachments };
      }
      const msg = err?.message || 'AI Assistant could not complete the request.';
      await this.audit.addMessage(conv.id, 'assistant', `Error: ${msg}`, 'error', attachments);
      throw new BadRequestException(msg);
    } finally {
      this.activeControllers.delete(cancelKey);
      this.activeCount = Math.max(0, this.activeCount - 1);
    }
  }

  private async tryFastToolDispatch(
    ctx: AiToolContext,
    prompt: string,
    permittedNames: string[],
    callbacks?: {
      onTool?: (toolName: string) => void;
      onAttachment?: (att: AiReportAttachment) => void;
    },
    attachmentsOut?: AiReportAttachment[],
  ): Promise<string | null> {
    const q = prompt.toLowerCase();
    const can = (name: string) => permittedNames.includes(name);

    // Route interactive request/submission/approval intents to Gemini for conversational slot-filling & tool calling
    if (
      /\b(apply|take|need|want|request|submit|file|cancel|approve|reject|resign|resignation|regularize|correction|correct|wfh|work\s*from\s*home|noc|shift\s*change|complaint|ticket|notice|announce|announcement|publish|post|forgot|reset\s*password|password\s*reset|leave\s*type|job\s*opening|candidate|application|team\s*chat|send\s*message|chahiye|chaye)\b|chat\s*ma|message\s*kar|mukvi|karvi|nakhvi|nakhu|sudhar|levi\s*che|rakhvi\s*che|(raja|leave|chhutti)\s*(jovi|muk|apply|cancel|le|lev|rakh|chahiye|chaye)/i.test(
        q,
      )
    ) {
      return null;
    }

    // Instant greeting / help response (< 5ms)
    if (/^(hi|hello|hey|hii|namaste|kem\s*cho|good\s*(morning|afternoon|evening)|help|\?)$/i.test(q.trim())) {
      return `Hello **${ctx.actor.firstName || 'there'}**! Ask me anything about your HRMS data — for example:\n- **Attendance** (e.g., *"My attendance this month"*, *"Aaje ketla absent che?"*)\n- **Salary & PF** (e.g., *"My last month salary slip"*, *"Mari salary mathi PF ketlu kapayu?"*)\n- **Leaves** (e.g., *"Mari ketli raja baki che?"*)\n- **Reports** (e.g., *"Attendance Excel for November"*)`;
    }

    const monthMap: Record<string, number> = {
      january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
      may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
      september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
    };
    let detectedMonth: number | undefined;
    for (const [mName, mNum] of Object.entries(monthMap)) {
      if (new RegExp(`\\b${mName}\\b`, 'i').test(q)) {
        detectedMonth = mNum;
        break;
      }
    }

    const period = /last\s+month|previous\s+month|pachla|pichle|agla/.test(q)
      ? 'last month'
      : /yesterday|kal/.test(q)
        ? 'yesterday'
        : /this\s+week/.test(q)
          ? 'this week'
          : /last\s+week/.test(q)
            ? 'last week'
            : /last\s+30\s+days/.test(q)
              ? 'last 30 days'
              : /this\s+month/.test(q)
                ? 'this month'
                : /today|aaje|aaj/.test(q)
                  ? 'today'
                  : undefined;

    // Resolve mentioned employee name for Admin/HR/Manager user-wise lookup
    let matchedEmp: { id: string; name: string } | null = null;
    if (ctx.companyId && ['ADMIN', 'HR', 'COMPANY_ADMIN', 'ORG_ADMIN', 'MANAGER', 'SUPERVISOR'].includes(ctx.roleUpper)) {
      const [empRows] = await db.query<RowDataPacket[]>(
        "SELECT id, CONCAT(IFNULL(firstName,''), ' ', IFNULL(lastName,'')) AS fullName, firstName FROM users WHERE companyId = ? AND deletedAt IS NULL LIMIT 100",
        [ctx.companyId],
      );
      for (const er of empRows) {
        const full = String(er.fullName || '').trim().toLowerCase();
        const first = String(er.firstName || '').trim().toLowerCase();
        if ((full && q.includes(full)) || (first && first.length >= 3 && new RegExp(`\\b${first}\\b`, 'i').test(q))) {
          if (String(er.id) !== ctx.actor.id) {
            matchedEmp = { id: String(er.id), name: String(er.fullName || '').trim() };
            break;
          }
        }
      }
    }

    const isExcel = /excel|xlsx|sheet|spreadsheet/.test(q);
    const isPdf = /\bpdf\b/.test(q);

    let toolName: string | null = null;
    const args: Record<string, unknown> = {};
    if (detectedMonth) args.month = detectedMonth;
    else if (period) args.period = period;

    if (matchedEmp) {
      args.employeeId = matchedEmp.id;
      if (/salary\s*slip|payslip|pagar\s*slip/.test(q) && isPdf && can('generate_salary_slip_pdf')) {
        toolName = 'generate_salary_slip_pdf';
      } else if (/salary|selery|pagar|payslip|pf|deduct/.test(q) && can('get_employee_salary')) {
        toolName = 'get_employee_salary';
      } else if (/leave|raja|chhutti/.test(q) && can('get_employee_leave_balance')) {
        toolName = 'get_employee_leave_balance';
      } else if (/attend|haajri|hajri|hours|kalak|overtime|ot/.test(q) && can('get_employee_attendance')) {
        toolName = 'get_employee_attendance';
      } else if (can('get_employee_details')) {
        toolName = 'get_employee_details';
        args.query = matchedEmp.name;
      }
    } else if ((isExcel || isPdf) && /attend|haajri|hajri/.test(q)) {
      toolName = isExcel ? 'generate_attendance_excel' : 'generate_attendance_pdf';
      if (!args.period) args.period = 'last month';
    } else if ((isExcel || isPdf) && /payroll|pagar|selery|salary/.test(q) && !/slip/.test(q)) {
      toolName = isExcel ? 'generate_payroll_excel' : 'generate_payroll_pdf';
      if (!args.period) args.period = 'last month';
    } else if ((isExcel || isPdf) && /leave|raja|chhutti/.test(q)) {
      toolName = isExcel ? 'generate_leave_excel' : 'generate_leave_pdf';
    } else if (isExcel && /emp|staff|directory|karmachari/.test(q)) {
      toolName = 'generate_employee_excel';
    } else if (/salary\s*slip|payslip|pagar\s*slip/.test(q) && !/other|another/.test(q)) {
      toolName = 'generate_salary_slip_pdf';
      if (!args.period) args.period = 'last month';
    } else if (/absent|aaje\s+ketla|nathi\s+aavya|nahi\s+aaya|chhutti\s+par/.test(q) && can('get_absent_employees')) {
      toolName = 'get_absent_employees';
      if (!args.period) args.period = 'today';
    } else if (/not\s+checked\s+out|check\s*out\s+baki|clock\s*out\s+baki/.test(q) && can('get_present_employees')) {
      toolName = 'get_present_employees';
      args.onlyNotCheckedOut = true;
    } else if (/late|modu|der\s+se/.test(q) && can('get_late_employees')) {
      toolName = 'get_late_employees';
      if (!args.period) args.period = 'this month';
    } else if (/pending\s+leave|baki\s+approve/.test(q) && can('get_pending_leave_requests')) {
      toolName = 'get_pending_leave_requests';
    } else if (/payroll\s+summary/.test(q) && can('get_payroll_summary')) {
      toolName = 'get_payroll_summary';
      if (!args.period) args.period = 'last month';
    } else if (/raja\s+baki|leave\s+balance|ketli\s+raja|kitni\s+chhutti/.test(q)) {
      toolName = 'get_my_leave_balance';
    } else if (/leave\s+history|mari\s+raja/.test(q)) {
      toolName = 'get_leave_history';
    } else if (/\bpf\b|provident/.test(q) && !/all|company|employee/.test(q)) {
      toolName = 'get_pf_details';
      if (!args.period) args.period = 'last month';
    } else if (/deduct|kapayu|kapa/.test(q)) {
      toolName = 'get_salary_deductions';
      if (!args.period) args.period = 'last month';
    } else if (/allowance|hra|bonus/.test(q)) {
      toolName = 'get_salary_allowances';
      if (!args.period) args.period = 'last month';
    } else if (/overtime|\bot\b/.test(q) && !/all|company/.test(q)) {
      toolName = 'get_overtime_details';
      if (!args.period) args.period = 'last month';
    } else if (/working\s+hours|ketla\s+kalak|kitne\s+ghante/.test(q)) {
      toolName = 'get_working_hours';
      if (!args.period) args.period = 'last month';
    } else if (/my\s+salary|mari\s+salary|mari\s+selery|maru\s+pagar|meri\s+salary/.test(q)) {
      toolName = 'get_my_salary';
      if (!args.period) args.period = 'last month';
    } else if (/my\s+attendance|mari\s+attendance|meri\s+attendance/.test(q)) {
      toolName = 'get_my_attendance';
      if (!args.period) args.period = 'this month';
    } else if (/company\s+attendance|team\s+attendance|all\s+attendance/.test(q) && can('get_company_attendance')) {
      toolName = 'get_company_attendance';
      if (!args.period) args.period = 'this month';
    } else if (/present|ketla\s+aavya/.test(q) && can('get_present_employees')) {
      toolName = 'get_present_employees';
    } else if (/employee\s+count|ketla\s+employee|ketla\s+staff|total\s+employee/.test(q) && can('get_employee_count')) {
      toolName = 'get_employee_count';
    } else if (/(employ|employee|staff|karmachari).*(name|list|naam|directory)|badha\s+employ/.test(q) && can('get_company_employees')) {
      toolName = 'get_company_employees';
    } else if (/department|vibhag/.test(q) && can('get_department_details')) {
      toolName = 'get_department_details';
    } else if (/shift|timing|samay/.test(q) && can('get_shift_details')) {
      toolName = 'get_shift_details';
    } else if (/holiday|raja\s+list/.test(q)) {
      toolName = 'get_company_holidays';
    } else if (/profile|who\s+am\s+i|maru\s+naam|mari\s+detail/.test(q)) {
      toolName = 'get_my_profile';
    }

    if (!toolName || !can(toolName)) return null;

    callbacks?.onTool?.(toolName);
    const exec = await this.registry.executeTool(ctx, toolName, args);
    if (exec.attachment) {
      attachmentsOut?.push(exec.attachment);
      callbacks?.onAttachment?.(exec.attachment);
    }

    const r = (exec.result || {}) as Record<string, any>;
    if (r.error) return `Access denied or error: ${r.error}`;
    if (r.message) return String(r.message);

    if (exec.attachment) {
      return `Your **${exec.attachment.fileName}** report is ready (${r.recordCount ?? 0} record(s)). Click **Download** below to save it.`;
    }
    if (toolName === 'get_company_employees') {
      const list = Array.isArray(r.employees) ? r.employees : [];
      if (list.length === 0) return 'No employees found.';
      return `Found **${r.count}** employee(s):\n\n| Name | Department | Role | Status |\n|---|---|---|---|\n${list.map((e: any) => `| ${`${e.firstName || ''} ${e.lastName || ''}`.trim() || e.email} | ${e.departmentName || 'General'} | ${e.role} | ${e.status} |`).join('\n')}`;
    }
    if (toolName === 'get_absent_employees') {
      const list = Array.isArray(r.absentEmployees) ? r.absentEmployees : [];
      if (list.length === 0) return `On **${r.date}**, **0** employees are absent.`;
      return `On **${r.date}**, **${r.count}** employee(s) are absent:\n\n${list.map((e: any) => `- **${e.employeeName}** (${e.departmentName || 'General'})`).join('\n')}`;
    }
    if (toolName === 'get_late_employees') {
      const list = Array.isArray(r.lateRecords) ? r.lateRecords : [];
      if (list.length === 0) return `No late check-ins found for **${r.period}**.`;
      return `Found **${r.count}** late check-in(s) for **${r.period}**:\n\n| Employee | Date | Late (min) |\n|---|---|---|\n${list.map((x: any) => `| ${x.employeeName} | ${x.workDate} | ${x.lateMinutes}m |`).join('\n')}`;
    }
    if (toolName === 'get_pending_leave_requests') {
      const list = Array.isArray(r.pendingRequests) ? r.pendingRequests : [];
      if (list.length === 0) return 'There are **0** pending leave requests.';
      return `There are **${r.count}** pending leave request(s):\n\n${list.map((l: any) => `- **${l.userName || l.employeeName || 'Employee'}** — ${l.leaveType || 'Leave'} (${l.startDate} to ${l.endDate})`).join('\n')}`;
    }
    if (toolName === 'get_my_leave_balance') {
      const data = r.leaveTypes?.data || [];
      if (!data.length) return `No leave types configured for ${r.year}.`;
      return `Your leave balance for **${r.year}**:\n\n| Leave Type | Total | Used | Remaining |\n|---|---|---|---|\n${data.map((t: any) => `| ${t.name} | ${t.daysPerYear ?? 'Unlimited'} | ${t.usedDays} | ${t.remainingDays ?? 'Unlimited'} |`).join('\n')}`;
    }
    if (toolName === 'get_pf_details') {
      return `PF details for **${r.payrollMonth}**:\n- **Employee PF (${r.employeePfRate}%):** ₹${Number(r.employeePfAmount || 0).toLocaleString('en-IN')}\n- **Employer PF (${r.employerPfRate}%):** ₹${Number(r.employerPfAmount || 0).toLocaleString('en-IN')}\n- **PF Wage:** ₹${Number(r.pfWage || 0).toLocaleString('en-IN')}`;
    }
    if (toolName === 'get_overtime_details') {
      return `Overtime summary (**${r.period}**):\n- **Overtime Days:** ${r.overtimeDaysCount}\n- **Total Overtime Hours:** ${r.totalOvertimeHours} hrs`;
    }
    if (toolName === 'get_payroll_summary') {
      const recs = Array.isArray(r.records) ? r.records : [];
      if (!recs.length) return `No payroll records found for **${r.period}**.`;
      return `Payroll summary for **${r.period}**:\n\n| Employee | Days | OT | Gross | PF | Net Pay | Status |\n|---|---|---|---|---|---|---|\n${recs.map((x: any) => `| ${x.userName} | ${x.presentDays} | ${x.overtimeHours}h | ₹${x.grossSalary} | ₹${x.employeePfAmount} | ₹${x.netSalary} | ${x.status} |`).join('\n')}`;
    }
    if (toolName === 'get_company_holidays') {
      const list = Array.isArray(r.holidays) ? r.holidays : [];
      if (!list.length) return 'No holidays found for your company.';
      return `Company holidays (**${r.count}**):\n\n${list.map((h: any) => `- **${h.date || h.holidayDate}** — ${h.name}`).join('\n')}`;
    }
    if (toolName === 'get_my_profile') {
      return `**Your Profile:**\n- **Name:** ${r.firstName || ''} ${r.lastName || ''}\n- **Email:** ${r.email}\n- **Role:** ${r.role}\n- **Department:** ${r.departmentName || 'General'}\n- **Company:** ${r.companyName || '—'}`;
    }
    if (toolName === 'get_employee_count') {
      return `**Employee Count:**\n- **Total:** ${r.total ?? 0}\n- **Active:** ${r.active ?? 0}\n- **Inactive:** ${r.inactive ?? 0}`;
    }
    if (toolName === 'get_department_details') {
      const list = Array.isArray(r.departments) ? r.departments : [];
      if (!list.length) return 'No departments found.';
      return `Departments (**${r.count}**):\n\n${list.map((d: any) => `- **${d.name}** (${d.employeeCount} employees)`).join('\n')}`;
    }
    if (toolName === 'get_shift_details') {
      return `**Shift Policy:**\n- **Shift Timing:** ${r.shiftStart} to ${r.shiftEnd}\n- **Grace Period:** ${r.graceMinutes} minutes`;
    }
    if (toolName === 'get_working_hours') {
      return `Working hours (**${r.period}**):\n- **Days Present:** ${r.daysPresent}\n- **Total Worked:** ${r.totalWorkedHours} hrs\n- **Overtime:** ${r.totalOvertimeHours} hrs`;
    }
    if (toolName === 'get_my_attendance' || toolName === 'get_company_attendance') {
      const recs = Array.isArray(r.records) ? r.records.slice(0, 15) : [];
      if (!recs.length) return `No attendance records found for **${r.period}**.`;
      return `Attendance (**${r.period}** — ${r.totalDaysLogged ?? r.count} record(s)):\n\n| Employee / Date | Status | Hours | OT |\n|---|---|---|---|\n${recs.map((x: any) => `| ${x.employeeName || x.date || x.workDate} | ${x.status} | ${x.workedHours ?? (Number(x.totalMinutes || 0) / 60).toFixed(2)}h | ${x.overtimeMinutes || 0}m |`).join('\n')}`;
    }
    if (toolName === 'get_present_employees') {
      const list = Array.isArray(r.employees) ? r.employees : [];
      if (!list.length) return `No matching present records on **${r.date}**.`;
      return `Employees on **${r.date}** (**${r.count}**):\n\n${list.map((e: any) => `- **${e.employeeName}** (${e.status})`).join('\n')}`;
    }
    if (toolName === 'get_employee_attendance') {
      const recs = Array.isArray(r.records) ? r.records.slice(0, 15) : [];
      if (!recs.length) return `No attendance records found for **${matchedEmp?.name || 'employee'}** (${r.period}).`;
      return `Attendance for **${matchedEmp?.name || 'Employee'}** (**${r.period}** — ${r.count} record(s)):\n\n| Date | Status | Hours | OT |\n|---|---|---|---|\n${recs.map((x: any) => `| ${x.workDate} | ${x.status} | ${(Number(x.totalMinutes || 0) / 60).toFixed(2)}h | ${x.overtimeMinutes || 0}m |`).join('\n')}`;
    }
    if (toolName === 'get_employee_salary') {
      return `Salary for **${matchedEmp?.name || r.userName || 'Employee'}** (**${r.payrollMonth}**):\n- **Present Days:** ${r.presentDays ?? 0}d\n- **Overtime:** ${r.overtimeHours ?? 0}h\n- **Gross:** ₹${Number(r.grossSalary || 0).toLocaleString('en-IN')}\n- **PF:** ₹${Number(r.employeePfAmount || 0).toLocaleString('en-IN')}\n- **Net Pay:** ₹${Number(r.netSalary || 0).toLocaleString('en-IN')}`;
    }
    if (toolName === 'get_employee_leave_balance') {
      const data = r.leaveTypes?.data || [];
      if (!data.length) return `No leave types configured for ${r.year}.`;
      return `Leave balance for **${matchedEmp?.name || 'Employee'}** (**${r.year}**):\n\n| Leave Type | Total | Used | Remaining |\n|---|---|---|---|\n${data.map((t: any) => `| ${t.name} | ${t.daysPerYear ?? 'Unlimited'} | ${t.usedDays} | ${t.remainingDays ?? 'Unlimited'} |`).join('\n')}`;
    }
    if (toolName === 'get_employee_details') {
      const emps = Array.isArray(r.employees) ? r.employees : [];
      if (!emps.length) return 'No matching employee found.';
      return emps.map((e: any) => `- **${e.firstName} ${e.lastName}** (${e.role}) • ${e.departmentName || 'General'} • ${e.email}`).join('\n');
    }
    if (toolName === 'get_my_salary' || toolName === 'get_salary_deductions' || toolName === 'get_salary_allowances') {
      const rec = r.payrollRecord || r;
      if (!rec || (!rec.grossSalary && !rec.salaryStructure)) return `No salary data found for **${r.period || 'this period'}**.`;
      if (rec.salaryStructure && !rec.payrollRecord) {
        const s = rec.salaryStructure;
        return `Your configured salary structure:\n- **Monthly Salary:** ₹${Number(s.monthlySalary || 0).toLocaleString('en-IN')}\n- **Basic:** ₹${Number(s.basicSalary || 0).toLocaleString('en-IN')}\n- **HRA:** ₹${Number(s.hra || 0).toLocaleString('en-IN')}\n- **OT Rate:** ₹${Number(s.overtimeRate || 0)}/hr`;
      }
      return `Salary summary (**${rec.payrollMonth || r.period}**):\n- **Gross Salary:** ₹${Number(rec.grossSalary || 0).toLocaleString('en-IN')}\n- **Employee PF:** ₹${Number(rec.employeePfAmount || 0).toLocaleString('en-IN')}\n- **Total Deductions:** ₹${Number(rec.totalDeductions || 0).toLocaleString('en-IN')}\n- **Net Salary:** ₹${Number(rec.netSalary || 0).toLocaleString('en-IN')}`;
    }
    return null;
  }
}
