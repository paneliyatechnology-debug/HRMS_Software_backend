import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { assertAccess } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { MODULE_CATALOG } from './industry.model.js';
import { createIndustry, listIndustries, updateIndustry } from './industry.service.js';

@Controller('industries')
export class IndustryController {
  @Get()
  list() {
    return listIndustries(false);
  }

  @Get('manage')
  @UseGuards(AccessTokenGuard)
  manage(@Req() request: Request) {
    assertAccess(actorOf(request).role, 'industry.manage');
    return listIndustries(true);
  }

  @Post()
  @UseGuards(AccessTokenGuard)
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    assertAccess(actorOf(request).role, 'industry.manage');
    const industry = await createIndustry({
      name: readName(body.name),
      code: readCode(body.code, body.name),
      modules: readModules(body.modules),
    });
    return { message: 'Industry created.', industry };
  }

  @Patch(':code')
  @UseGuards(AccessTokenGuard)
  async update(@Param('code') code: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    assertAccess(actorOf(request).role, 'industry.manage');
    const industry = await updateIndustry(readCode(code), {
      name: readName(body.name),
      status: readStatus(body.status),
      modules: readModules(body.modules),
    });
    return { message: 'Industry updated.', industry };
  }
}

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

function readName(value: unknown) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 120) throw new BadRequestException('name must be 2 to 120 characters.');
  return name;
}

function readCode(value: unknown, name?: unknown) {
  const source = String(value || name || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (source.length < 2 || source.length > 40) throw new BadRequestException('code must be 2 to 40 letters or numbers.');
  return source;
}

function readStatus(value: unknown) {
  const status = String(value || '').trim();
  if (status !== 'Active' && status !== 'Inactive') throw new BadRequestException('status must be Active or Inactive.');
  return status as 'Active' | 'Inactive';
}

function readModules(value: unknown) {
  if (!Array.isArray(value) || !value.length) throw new BadRequestException('modules must include at least one module.');
  const keys = [...new Set(value.map((item) => String(item || '').trim()).filter(Boolean))];
  const modules = keys.map((key) => MODULE_CATALOG.find((module) => module.key === key));
  if (!modules.length || modules.some((module) => !module)) throw new BadRequestException('modules contains an unknown module.');
  return modules.filter((module): module is (typeof MODULE_CATALOG)[number] => Boolean(module));
}
