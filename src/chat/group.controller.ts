import { Body, Controller, Delete, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AccessTokenGuard } from '../user/user.guard.js';
import type { UserRecord } from '../user/user.model.js';
import { TeamChatGateway } from './chat.gateway.js';
import { ChatService } from './chat.service.js';

@Controller('chat/groups')
@UseGuards(AccessTokenGuard)
export class GroupChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly gateway: TeamChatGateway,
  ) {}

  @Get()
  list(@Req() request: Request) {
    return this.chat.listGroups(actorOf(request));
  }

  @Post()
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const memberIds = Array.isArray(body.memberIds) ? body.memberIds.map((id) => String(id)) : [];
    const group = await this.chat.createGroup(actorOf(request), String(body.name || ''), memberIds);
    this.gateway.pushGroupList(group);
    if (group.chat) this.gateway.pushGroup(group.chat);
    return group;
  }

  @Post(':id/members')
  async addMember(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const added = await this.chat.addGroupMember(actorOf(request), id, String(body.userId || ''));
    this.gateway.pushGroupList(added);
    if (added.chat) this.gateway.pushGroup(added.chat);
    return added;
  }

  @Get(':id/members')
  members(@Param('id') id: string, @Req() request: Request) {
    return this.chat.listGroupMembers(actorOf(request), id);
  }

  @Delete(':id/members/:userId')
  async removeMember(@Param('id') id: string, @Param('userId') userId: string, @Req() request: Request) {
    const removed = await this.chat.removeGroupMember(actorOf(request), id, userId);
    this.gateway.pushGroupList(removed);
    if (removed.chat) this.gateway.pushGroup(removed.chat);
    return removed;
  }

  @Post(':id/leave')
  async leave(@Param('id') id: string, @Req() request: Request) {
    const left = await this.chat.leaveGroup(actorOf(request), id);
    this.gateway.pushGroupList(left);
    if (left.chat) this.gateway.pushGroup(left.chat);
    return left;
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() request: Request) {
    const deleted = await this.chat.deleteGroup(actorOf(request), id);
    this.gateway.pushGroupList(deleted);
    return deleted;
  }

  @Get(':id/messages')
  messages(@Param('id') id: string, @Query('page') page: string, @Query('limit') limit: string, @Req() request: Request) {
    return this.chat.listGroupMessages(actorOf(request), id, numberOf(page, 1), numberOf(limit, 50));
  }

  @Post(':id/messages')
  async send(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const chat = await this.chat.sendGroup(actorOf(request), id, String(body.text || ''));
    this.gateway.pushGroup(chat);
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
