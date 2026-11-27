import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ACCESS_DENIED, hasPermission } from '../permission/permission.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { actorOf, companyFor } from './manager.access.js';
import { assertDateOrder, readDate, readDescription, readId, readPriority, readStatus, readTitle } from './manager.input.js';
import { TASK_STATUSES, type TaskStatus } from './manager.model.js';
import { ManagerService } from './manager.service.js';
import { TeamChatGateway } from '../chat/chat.gateway.js';

@Controller('tasks')
@UseGuards(AccessTokenGuard)
export class TaskController {
  constructor(
    private readonly manager: ManagerService,
    private readonly gateway: TeamChatGateway,
  ) {}

  @Post()
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'task.manage');
    const startDate = readDate(body.startDate, 'startDate', true);
    const dueDate = readDate(body.dueDate, 'dueDate', true);
    if (!startDate || !dueDate) throw new BadRequestException('startDate and dueDate are required.');
    assertDateOrder(startDate, dueDate);
    const teamId = readId(body.teamId, 'teamId');
    await this.manager.assertTaskTeam(actor.id, actor.role, companyId, teamId);
    const task = await this.manager.createTask({
      companyId,
      teamId,
      assigneeId: readId(body.assigneeId, 'assigneeId'),
      title: readTitle(body.title),
      description: readDescription(body.description),
      priority: readPriority(body.priority),
      status: readStatus(body.status, 'Pending'),
      startDate,
      dueDate,
      createdBy: actor.id,
    });
    if (task.assigneeId !== actor.id) {
      this.gateway.pushNotice({
        companyId,
        userIds: [task.assigneeId],
        kind: 'task',
        title: 'New task',
        message: `${task.title} was assigned to you.`,
        module: 'tasks',
      });
    }
    return { message: 'Task assigned.', task };
  }

  @Get()
  list(@Req() request: Request, @Query('teamId') teamId = '', @Query('assigneeId') assigneeId = '', @Query('status') status = '') {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'task.manage', 'task.own');
    const own = !hasPermission(actor.role, 'task.manage');
    if (own && assigneeId.trim() && assigneeId.trim() !== actor.id) throw new ForbiddenException(ACCESS_DENIED);
    return this.manager.listTasks(companyId, {
      teamId: own ? undefined : teamId.trim() || undefined,
      assigneeId: own ? actor.id : assigneeId.trim() || undefined,
      status: readOptionalStatus(status),
      leaderId: actor.role === 'MANAGER' ? actor.id : undefined,
    });
  }

  @Get(':id')
  async findOne(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'task.manage', 'task.own');
    const task = await this.manager.getTask(companyId, id);
    if (!hasPermission(actor.role, 'task.manage') && task.assigneeId !== actor.id) throw new ForbiddenException(ACCESS_DENIED);
    if (hasPermission(actor.role, 'task.manage')) await this.manager.assertTaskTeam(actor.id, actor.role, companyId, task.teamId);
    return task;
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'task.manage', 'task.own');
    if (!hasPermission(actor.role, 'task.manage')) {
      const current = await this.manager.getTask(companyId, id);
      const task = await this.manager.updateOwnTask(companyId, id, actor.id, {
        status: readStatus(body.status),
        description: body.description === undefined ? current.description : readDescription(body.description),
      });
      this.gateway.pushNotice({
        companyId,
        rooms: [`notice-task:${companyId}`],
        kind: 'task',
        title: 'Task updated',
        message: `${task.title} is now ${task.status}.`,
        module: 'tasks',
      });
      return { message: 'Task updated.', task };
    }
    const startDate = readDate(body.startDate, 'startDate', true);
    const dueDate = readDate(body.dueDate, 'dueDate', true);
    if (!startDate || !dueDate) throw new BadRequestException('startDate and dueDate are required.');
    assertDateOrder(startDate, dueDate);
    const teamId = readId(body.teamId, 'teamId');
    await this.manager.assertTaskTeam(actor.id, actor.role, companyId, teamId);
    const task = await this.manager.updateTask(companyId, id, {
      title: readTitle(body.title),
      description: readDescription(body.description),
      teamId,
      assigneeId: readId(body.assigneeId, 'assigneeId'),
      priority: readPriority(body.priority),
      status: readStatus(body.status, 'Pending'),
      startDate,
      dueDate,
    });
    if (task.assigneeId !== actor.id) {
      this.gateway.pushNotice({
        companyId,
        userIds: [task.assigneeId],
        kind: 'task',
        title: 'Task edited',
        message: `${task.title} was updated.`,
        module: 'tasks',
      });
    }
    return { message: 'Task updated.', task };
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'task.manage');
    const task = await this.manager.getTask(companyId, id);
    await this.manager.deleteTask(companyId, id);
    if (task.assigneeId !== actor.id) {
      this.gateway.pushNotice({
        companyId,
        userIds: [task.assigneeId],
        kind: 'task',
        title: 'Task deleted',
        message: `${task.title} was removed.`,
        module: 'tasks',
      });
    }
    return { message: 'Task deleted.' };
  }
}

function readOptionalStatus(value: string): TaskStatus | undefined {
  const text = value.trim();
  if (!text) return undefined;
  if (!TASK_STATUSES.includes(text as TaskStatus)) throw new BadRequestException('status must be Pending, In Progress, or Done.');
  return text as TaskStatus;
}
