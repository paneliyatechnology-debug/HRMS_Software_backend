import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AccessTokenGuard } from '../user/user.guard.js';
import { actorOf, companyFor } from './manager.access.js';
import { readId, readName } from './manager.input.js';
import { ChatService } from '../chat/chat.service.js';
import { ManagerService } from './manager.service.js';

@Controller('teams')
@UseGuards(AccessTokenGuard)
export class TeamController {
  constructor(
    private readonly manager: ManagerService,
    private readonly chat: ChatService,
  ) {}

  @Post()
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'team.manage');
    const team = await this.manager.createTeam(companyId, readName(body.name, 'name'), readId(body.departmentId, 'departmentId'));
    return { message: 'Team created.', team };
  }

  @Get()
  list(@Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'team.manage', 'task.manage');
    return this.manager.listTeams(companyId);
  }

  @Post(':id/leader')
  async setLeader(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'team.manage');
    const team = await this.manager.setLeader(companyId, id, readId(body.userId, 'userId'));
    return { message: 'Team leader saved. This member is now a manager.', team };
  }

  @Post(':id/members')
  async addMember(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'team.manage');
    const team = await this.manager.addMember(companyId, id, readId(body.userId, 'userId'));
    return { message: 'Employee added to the team.', team };
  }

  @Delete(':id/members/:userId')
  async removeMember(@Param('id') id: string, @Param('userId') userId: string, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'team.manage');
    const team = await this.manager.removeMember(companyId, id, userId);
    return { message: 'Employee removed from the team.', team };
  }

  @Get('mine')
  mine(@Req() request: Request) {
    return this.chat.myTeams(actorOf(request));
  }

  @Get(':id')
  findOne(@Param('id') id: string, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'team.manage', 'task.manage');
    return this.manager.getTeam(companyId, id);
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'team.manage');
    const team = await this.manager.updateTeam(companyId, id, readName(body.name, 'name'), readId(body.departmentId, 'departmentId'));
    return { message: 'Team updated.', team };
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'team.manage');
    await this.manager.deleteTeam(companyId, id);
    return { message: 'Team deleted.' };
  }
}
