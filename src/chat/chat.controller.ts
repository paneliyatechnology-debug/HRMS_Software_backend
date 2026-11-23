import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AccessTokenGuard } from '../user/user.guard.js';
import type { UserRecord } from '../user/user.model.js';
import { TeamChatGateway } from './chat.gateway.js';
import { ChatService } from './chat.service.js';

@Controller('teams')
@UseGuards(AccessTokenGuard)
export class TeamChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly gateway: TeamChatGateway,
  ) {}

  @Get(':id/chat')
  list(@Param('id') id: string, @Query('page') page: string, @Query('limit') limit: string, @Req() request: Request) {
    return this.chat.list(actorOf(request), id, numberOf(page, 1), numberOf(limit, 30));
  }

  @Post(':id/chat')
  async send(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const chat = await this.chat.send(actorOf(request), id, String(body.text || ''));
    this.gateway.push(chat);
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
