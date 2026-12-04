import { Body, Controller, Delete, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AccessTokenGuard } from '../user/user.guard.js';
import type { UserRecord } from '../user/user.model.js';
import { TeamChatGateway } from './chat.gateway.js';
import { ChatService } from './chat.service.js';

@Controller('chat/direct')
@UseGuards(AccessTokenGuard)
export class DirectChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly gateway: TeamChatGateway,
  ) {}

  @Get()
  contacts(@Req() request: Request) {
    return this.chat.directContacts(actorOf(request));
  }

  @Delete()
  clearAll(@Req() request: Request) {
    return this.chat.clearAllDirectAndGroups(actorOf(request));
  }

  @Get(':userId')
  async list(@Param('userId') userId: string, @Query('page') page: string, @Query('limit') limit: string, @Req() request: Request) {
    const actor = actorOf(request);
    const read = await this.chat.markDirectRead(actor, userId);
    if (read) this.gateway.pushDirectRead(read);
    return this.chat.listDirect(actor, userId, numberOf(page, 1), numberOf(limit, 50));
  }

  @Delete(':userId')
  clear(@Param('userId') userId: string, @Req() request: Request) {
    return this.chat.clearDirect(actorOf(request), userId);
  }

  @Post(':userId')
  async send(@Param('userId') userId: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const chat = await this.chat.sendDirect(actorOf(request), userId, String(body.text || ''), body.attachment);
    this.gateway.pushDirect(chat);
    return { message: 'Message sent.', chat };
  }
}

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

function numberOf(value: string, fallback: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
