import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { CloudinaryService } from '../service/cloudinary.service.js';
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
    private readonly cloudinary: CloudinaryService,
  ) {}

  @Get()
  list(@Req() request: Request) {
    return this.chat.listGroups(actorOf(request));
  }

  @Post()
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const rawMembers = body.memberIds;
    let memberIds: string[] = [];
    if (Array.isArray(rawMembers)) {
      memberIds = rawMembers.map((id) => String(id));
    } else if (typeof rawMembers === 'string' && rawMembers.trim()) {
      try {
        const parsed = JSON.parse(rawMembers);
        if (Array.isArray(parsed)) memberIds = parsed.map((id) => String(id));
      } catch {
        memberIds = rawMembers.split(',').map((s) => s.trim()).filter(Boolean);
      }
    }
    const avatarUrl = await this.resolveGroupPhoto(request, body);
    const group = await this.chat.createGroup(actor, String(body.name || ''), memberIds, avatarUrl);
    this.gateway.pushGroupList(group);
    if (group.chat) this.gateway.pushGroup(group.chat);
    return group;
  }

  @Patch(':id')
  async updateProfile(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const uploadedUrl = await this.resolveGroupPhoto(request, body);
    const updated = await this.chat.updateGroupProfile(actor, id, {
      name: body.name !== undefined ? String(body.name) : undefined,
      avatarUrl: uploadedUrl !== undefined ? uploadedUrl : undefined,
    });
    this.gateway.pushGroupList(updated);
    if (updated.chat) this.gateway.pushGroup(updated.chat);
    return updated;
  }

  private async resolveGroupPhoto(request: Request, body: Record<string, unknown>): Promise<string | null | undefined> {
    const files = (request as Request & { files?: Record<string, Express.Multer.File[]> }).files;
    const photo = files?.photo?.[0] || files?.file?.[0];
    if (photo) {
      return await this.cloudinary.uploadProfilePhoto(photo);
    }
    if (body.avatarUrl !== undefined) {
      return body.avatarUrl ? String(body.avatarUrl) : null;
    }
    return undefined;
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

  @Delete(':id/messages')
  async clearMessages(@Param('id') id: string, @Req() request: Request) {
    const cleared = await this.chat.clearGroupMessages(actorOf(request), id);
    this.gateway.pushGroupList(cleared);
    return cleared;
  }

  @Get(':id/messages')
  messages(@Param('id') id: string, @Query('page') page: string, @Query('limit') limit: string, @Req() request: Request) {
    return this.chat.listGroupMessages(actorOf(request), id, numberOf(page, 1), numberOf(limit, 50));
  }

  @Post(':id/messages')
  async send(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const chat = await this.chat.sendGroup(actorOf(request), id, String(body.text || ''), body.attachment);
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
