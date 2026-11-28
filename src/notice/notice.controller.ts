import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { TeamChatGateway } from '../chat/chat.gateway.js';
import { FcmService } from '../service/fcm.service.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { NoticeService } from './notice.service.js';

const NOTICE_CREATORS = ['ADMIN', 'HR', 'MANAGER'];

@Controller('notices')
@UseGuards(AccessTokenGuard)
export class NoticeController {
  constructor(
    private readonly notices: NoticeService,
    private readonly gateway: TeamChatGateway,
    private readonly fcm: FcmService,
  ) {}

  @Post('fcm-token')
  saveFcmToken(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const token = String(body.token || '').trim();
    if (!token) throw new BadRequestException('token is required.');
    return this.fcm.saveToken(actor.id, actor.companyId || null, token);
  }

  @Delete('fcm-token')
  removeFcmToken(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const token = body?.token ? String(body.token).trim() : undefined;
    return this.fcm.removeToken(actor.id, token);
  }

  @Patch('read-all')
  markAllRead(@Req() request: Request) {
    const actor = actorOf(request);
    if (!actor.companyId) throw new ForbiddenException('Your account is not linked to a company.');
    return this.notices.markAllRead(actor.companyId, actor.id);
  }

  @Patch(':id/read')
  markRead(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    if (!actor.companyId) throw new ForbiddenException('Your account is not linked to a company.');
    return this.notices.markRead(actor.companyId, actor.id, id);
  }

  @Get()
  list(
    @Req() request: Request,
    @Query('page') page = '1',
    @Query('limit') limit = '20',
  ) {
    const actor = actorOf(request);
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(limit) || 20));
    if (!actor.companyId) {
      return { data: [], page: pageNumber, limit: pageSize, total: 0, totalPages: 1 };
    }
    return this.notices.list(actor.companyId, actor.id, pageNumber, pageSize);
  }

  @Get('board')
  board(@Req() request: Request) {
    const actor = actorOf(request);
    if (!actor.companyId) return [];
    return this.notices.listBoard(actor.companyId, actor.id, actor.role === 'HR' || actor.role === 'MANAGER', actor.role === 'ADMIN');
  }

  @Post()
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertCreator(actor);
    const created = await this.notices.createBoard({
      companyId: actor.companyId || '',
      authorId: actor.id,
      authorName: `${actor.firstName} ${actor.lastName}`.trim(),
      authorRole: actor.role,
      title: String(body.title || ''),
      content: String(body.content || body.message || ''),
      priority: String(body.priority || 'Medium'),
      audience: String(body.targetAudience || 'All'),
      targetUserId: String(body.targetEmployeeId || body.targetUserId || ''),
      departmentName: String(body.departmentName || ''),
    });
    if (created.recipientIds.length) {
      this.gateway.pushNotice({
        companyId: actor.companyId || '',
        userIds: created.recipientIds,
        id: `board-${created.notice.id}`,
        kind: 'message',
        title: created.notice.title,
        message: created.notice.content,
        module: 'announcements',
      });
    }
    return { message: 'Notice published.', notice: created.notice };
  }

  @Delete('board/:id')
  remove(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    assertCreator(actor);
    return this.notices.deleteBoard(actor.companyId || '', id);
  }

  @Delete(':id')
  dismiss(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    if (!actor.companyId) throw new ForbiddenException('Your account is not linked to a company.');
    return this.notices.dismiss(actor.companyId, actor.id, id);
  }

  @Delete()
  clear(@Req() request: Request) {
    const actor = actorOf(request);
    if (!actor.companyId) throw new ForbiddenException('Your account is not linked to a company.');
    return this.notices.clear(actor.companyId, actor.id);
  }
}

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

function assertCreator(actor: UserRecord) {
  if (!actor.companyId) throw new ForbiddenException('Your account is not linked to a company.');
  if (!NOTICE_CREATORS.includes(actor.role)) throw new ForbiddenException('Only Admin, HR, or Manager can create a notice.');
}
