import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AccessTokenGuard } from '../user/user.guard.js';
import type { UserRecord } from '../user/user.model.js';
import { TeamChatGateway } from './chat.gateway.js';
import { ChatService } from './chat.service.js';

@Controller('chat/staff')
@UseGuards(AccessTokenGuard)
export class StaffChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly gateway: TeamChatGateway,
  ) {}

  @Get()
  threads(@Req() request: Request) {
    return this.chat.staffThreads(actorOf(request));
  }

  @Get(':employeeId')
  async list(@Param('employeeId') employeeId: string, @Query('page') page: string, @Query('limit') limit: string, @Req() request: Request) {
    const actor = actorOf(request);
    const read = await this.chat.markStaffRead(actor, employeeId);
    if (read) this.gateway.pushStaffRead(read);
    return this.chat.listStaff(actor, employeeId, numberOf(page, 1), numberOf(limit, 50));
  }

  @Post(':employeeId')
  async send(@Param('employeeId') employeeId: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const chat = await this.chat.sendStaff(actorOf(request), employeeId, String(body.text || ''));
    this.gateway.pushStaff(chat);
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
