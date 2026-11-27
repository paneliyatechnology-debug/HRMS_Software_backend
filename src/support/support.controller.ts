import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ACCESS_DENIED, assertAccess } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { SUPPORT_KINDS, SUPPORT_STATUSES, type SupportKind, type SupportStatus } from './support.model.js';
import { SupportService } from './support.service.js';

@Controller('support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  async create(@Body() body: Record<string, unknown>) {
    const request = await this.support.create({
      kind: readKind(body.kind ?? body.type),
      name: readName(body.name),
      email: readEmail(body.email),
      phone: optionalText(body.phone, 20, 'phone'),
      companyName: optionalText(body.companyName, 160, 'companyName'),
      message: readMessage(body.message),
    });
    return { message: 'Support request received.', request };
  }

  @Get()
  @UseGuards(AccessTokenGuard)
  list(
    @Req() request: Request,
    @Query('kind') kind = '',
    @Query('status') status = '',
    @Query('search') search = '',
    @Query('page') page = '1',
    @Query('limit') limit = '10',
  ) {
    assertSuperAdmin(request);
    if (kind && kind !== 'Demo' && kind !== 'Contact') throw new BadRequestException('kind must be Demo or Contact.');
    if (status && status !== 'New' && status !== 'Read' && status !== 'Closed') {
      throw new BadRequestException('status must be New, Read, or Closed.');
    }
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(limit) || 10));
    return this.support.findPage({ page: pageNumber, limit: pageSize, kind, status, search });
  }

  @Get(':id')
  @UseGuards(AccessTokenGuard)
  findOne(@Param('id') id: string, @Req() request: Request) {
    assertSuperAdmin(request);
    return this.support.findOne(id);
  }

  @Patch(':id')
  @UseGuards(AccessTokenGuard)
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    assertSuperAdmin(request);
    const item = await this.support.updateStatus(id, readStatus(body.status));
    return { message: 'Support request updated.', request: item };
  }
}

function assertSuperAdmin(request: Request) {
  const actor = (request as Request & { user: UserRecord }).user;
  assertAccess(actor.role, 'support.manage');
  if (actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
}

function readKind(value: unknown): SupportKind {
  const text = String(value || '').trim().toLowerCase();
  const match = SUPPORT_KINDS.find((kind) => kind.toLowerCase() === text);
  if (!match) throw new BadRequestException('kind must be Demo or Contact.');
  return match;
}

function readName(value: unknown) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw new BadRequestException('name must be 2 to 80 characters.');
  return name;
}

function readEmail(value: unknown) {
  const email = String(value || '').trim().toLowerCase();
  if (!email.includes('@') || email.length > 160) throw new BadRequestException('Enter a valid email.');
  return email;
}

function readMessage(value: unknown) {
  const message = String(value || '').trim();
  if (message.length < 2 || message.length > 1000) throw new BadRequestException('message must be 2 to 1000 characters.');
  return message;
}

function optionalText(value: unknown, max: number, field: string) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  if (text.length > max) throw new BadRequestException(`${field} must be ${max} characters or less.`);
  return text || null;
}

function readStatus(value: unknown): SupportStatus {
  const status = String(value || '').trim();
  if (!SUPPORT_STATUSES.includes(status as SupportStatus)) throw new BadRequestException('status must be New, Read, or Closed.');
  return status as SupportStatus;
}
