import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AccessTokenGuard } from '../user/user.guard.js';
import { actorOf, companyFor } from './manager.access.js';
import { readName } from './manager.input.js';
import { ManagerService } from './manager.service.js';

@Controller('departments')
@UseGuards(AccessTokenGuard)
export class DepartmentController {
  constructor(private readonly manager: ManagerService) {}

  @Post()
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'department.manage');
    const department = await this.manager.createDepartment(companyId, readName(body.name, 'name'));
    return { message: 'Department created.', department };
  }

  @Get()
  list(@Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'department.manage', 'task.manage');
    return this.manager.listDepartments(companyId);
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'department.manage');
    const department = await this.manager.updateDepartment(companyId, id, readName(body.name, 'name'));
    return { message: 'Department updated.', department };
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'department.manage');
    await this.manager.deleteDepartment(companyId, id);
    return { message: 'Department deleted.' };
  }
}
