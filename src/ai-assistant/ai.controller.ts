import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PremiumService } from '../premium/premium.service.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import type { UserRecord } from '../user/user.model.js';
import { AiReportService } from './ai-report.service.js';
import { AiService } from './ai.service.js';

function actorOf(req: Request): UserRecord {
  const user = (req as Request & { user?: UserRecord }).user;
  if (!user) throw new ForbiddenException('Authentication required.');
  return user;
}

@Controller('ai')
@UseGuards(AccessTokenGuard)
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly reports: AiReportService,
    private readonly premium: PremiumService,
  ) {}

  private async assertAiEnabled(actor: UserRecord) {
    const roleUpper = String(actor.role || '').toUpperCase();
    if (roleUpper === 'SUPER_ADMIN') return;
    if (!actor.companyId) throw new ForbiddenException('Your account is not linked to a company.');
    const blocked = await this.premium.featureBlockMessage(actor.companyId, 'ai_assistant');
    if (blocked) throw new ForbiddenException(blocked);
  }

  @Get('health')
  async health(@Req() req: Request) {
    const actor = actorOf(req);
    const status = await this.ai.health();
    let planAllowed = true;
    let planMessage: string | null = null;
    if (String(actor.role || '').toUpperCase() !== 'SUPER_ADMIN' && actor.companyId) {
      planMessage = await this.premium.featureBlockMessage(actor.companyId, 'ai_assistant');
      planAllowed = !planMessage;
    }
    return { ...status, planAllowed, planMessage };
  }

  @Get('suggestions')
  async suggestions(@Req() req: Request) {
    const actor = actorOf(req);
    await this.assertAiEnabled(actor);
    return this.ai.suggestions(actor);
  }

  @Get('conversations')
  async listConversations(@Req() req: Request) {
    const actor = actorOf(req);
    await this.assertAiEnabled(actor);
    return { data: await this.ai.listConversations(actor) };
  }

  @Post('conversations')
  async createConversation(@Req() req: Request, @Body() body: { title?: string }) {
    const actor = actorOf(req);
    await this.assertAiEnabled(actor);
    return this.ai.createConversation(actor, body?.title);
  }

  @Get('conversations/:id')
  async getConversation(@Req() req: Request, @Param('id') id: string) {
    const actor = actorOf(req);
    await this.assertAiEnabled(actor);
    return this.ai.getConversationWithMessages(actor, id);
  }

  @Patch('conversations/:id')
  async renameConversation(@Req() req: Request, @Param('id') id: string, @Body() body: { title?: string }) {
    const actor = actorOf(req);
    await this.assertAiEnabled(actor);
    return this.ai.renameConversation(actor, id, String(body?.title || ''));
  }

  @Delete('conversations/:id')
  async deleteConversation(@Req() req: Request, @Param('id') id: string) {
    const actor = actorOf(req);
    await this.assertAiEnabled(actor);
    return this.ai.deleteConversation(actor, id);
  }

  @Post('chat')
  async chat(@Req() req: Request, @Body() body: { conversationId?: string; message?: string }) {
    const actor = actorOf(req);
    await this.assertAiEnabled(actor);
    return this.ai.processChat(actor, {
      conversationId: body?.conversationId,
      message: String(body?.message || ''),
    });
  }

  @Post('chat/stream')
  async chatStream(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: { conversationId?: string; message?: string },
  ) {
    const actor = actorOf(req);
    await this.assertAiEnabled(actor);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await this.ai.processChat(
        actor,
        { conversationId: body?.conversationId, message: String(body?.message || '') },
        {
          onMeta: (meta) => sendEvent('meta', meta),
          onTool: (toolName) => sendEvent('tool', { toolName }),
          onToken: (token) => sendEvent('token', { token }),
          onAttachment: (att) => sendEvent('attachment', att),
        },
      );
      sendEvent('done', result);
    } catch (err: any) {
      sendEvent('error', { message: err?.message || 'AI streaming failed.' });
    } finally {
      if (!res.writableEnded) res.end();
    }
  }

  @Post('chat/cancel')
  async cancel(@Req() req: Request, @Body() body: { conversationId?: string }) {
    const actor = actorOf(req);
    return this.ai.cancelGeneration(actor, body?.conversationId);
  }

  @Get('reports/:id/download')
  async downloadReport(@Req() req: Request, @Res() res: Response, @Param('id') id: string) {
    const actor = actorOf(req);
    await this.assertAiEnabled(actor);
    const file = await this.reports.getAuthorizedReportFile(id, actor.id, actor.companyId ?? null);
    res.setHeader(
      'Content-Type',
      file.fileType === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'application/pdf',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.send(file.buffer);
  }
}
