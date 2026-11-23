import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Post, Put, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ACCESS_DENIED, assertAccess, hasPermission } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { PayrollService, readSalaryFromBody } from './payroll.service.js';

@Controller('payroll')
@UseGuards(AccessTokenGuard)
export class PayrollController {
  constructor(private readonly payroll: PayrollService) {}

  @Put('bank-date')
  async saveBankDate(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    const companyId = companyFor(actor, 'payroll.manage');
    return { message: 'Salary date saved.', ...(await this.payroll.setBankDate(companyId, String(body.date || ''), actor.id)) };
  }

  @Get('bank')
  async myBank(@Req() request: Request) {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'payroll.manage', 'payroll.own');
    return this.payroll.bankStatus(companyId, actor.id);
  }

  @Post('bank')
  async addBank(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    if (!['HR', 'MANAGER', 'EMPLOYEE'].includes(actor.role)) throw new ForbiddenException(ACCESS_DENIED);
    const companyId = companyFor(actor, 'payroll.manage', 'payroll.own');
    const bank = await this.payroll.addBank(companyId, actor.id, {
      bankName: String(body.bankName || ''),
      accountHolderName: String(body.accountHolderName || ''),
      accountNumber: String(body.accountNumber || ''),
      ifsc: String(body.ifsc || ''),
    });
    return { message: 'Bank details saved.', bank };
  }

  @Put('salaries/:userId')
  async saveSalary(@Param('userId') userId: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'payroll.manage');
    const input = readSalaryFromBody(body, actor.id);
    if (!input) throw new BadRequestException('basicSalary is required.');
    const salary = await this.payroll.saveSalary(companyId, userId, actor.role, input);
    return { message: 'Salary saved.', salary };
  }

  @Get('salaries')
  listSalaries(@Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'payroll.manage');
    return this.payroll.listSalaries(companyId, salaryRoles(actorOf(request).role));
  }

  @Get('salaries/:userId')
  history(@Param('userId') userId: string, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'payroll.manage');
    return this.payroll.salaryHistory(companyId, userId, actorOf(request).role);
  }

  @Post('runs')
  async run(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'payroll.manage');
    const period = readPeriod(body.year, body.month);
    const result = await this.payroll.run(companyId, period.year, period.month, actor.id, salaryRoles(actor.role));
    return { message: 'Payroll generated.', ...result };
  }

  @Get('payslips')
  list(
    @Req() request: Request,
    @Query('year') year = '',
    @Query('month') month = '',
    @Query('userId') userId = '',
    @Query('mine') mine = '',
  ) {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'payroll.manage', 'payroll.own');
    const own = !hasPermission(actor.role, 'payroll.manage') || mine === '1';
    if (own && userId.trim() && userId.trim() !== actor.id) throw new ForbiddenException(ACCESS_DENIED);
    const period = readOptionalPeriod(year, month);
    return this.payroll.listPayslips(companyId, {
      year: period.year,
      month: period.month,
      userId: own ? actor.id : userId.trim() || undefined,
      releasedOnly: own && actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN',
    });
  }

  @Get('payslips/:id/pdf')
  async downloadPdf(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'payroll.manage', 'payroll.own');
    const payslip = await this.payroll.getPayslip(companyId, id);
    if (!hasPermission(actor.role, 'payroll.manage')) {
      if (payslip.userId !== actor.id) throw new ForbiddenException(ACCESS_DENIED);
      const window = await this.payroll.salaryWindow(companyId);
      if (!window.released || payslip.year !== window.year || payslip.month !== window.month) throw new ForbiddenException(ACCESS_DENIED);
    }
    const file = await this.payroll.payslipPdf(companyId, id);
    return new StreamableFile(Buffer.from(file.bytes), {
      type: 'application/pdf',
      disposition: `attachment; filename="${file.filename}"`,
    });
  }

  @Post('payslips/:id/paid')
  async markPaid(@Param('id') id: string, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'payroll.manage');
    const payslip = await this.payroll.markPaid(companyId, id, actorOf(request).role);
    return { message: 'Payslip marked as paid.', payslip };
  }

  @Get('payslips/:id')
  async findOne(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = companyFor(actor, 'payroll.manage', 'payroll.own');
    const payslip = await this.payroll.getPayslip(companyId, id);
    if (!hasPermission(actor.role, 'payroll.manage')) {
      if (payslip.userId !== actor.id) throw new ForbiddenException(ACCESS_DENIED);
      const window = await this.payroll.salaryWindow(companyId);
      if (!window.released || payslip.year !== window.year || payslip.month !== window.month) throw new ForbiddenException(ACCESS_DENIED);
    }
    return payslip;
  }
}

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

function salaryRoles(role: string) {
  if (role === 'ADMIN') return ['EMPLOYEE', 'HR', 'MANAGER'];
  return ['EMPLOYEE'];
}

function companyFor(actor: UserRecord, ...keys: string[]) {
  assertAccess(actor.role, ...keys);
  if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
  return actor.companyId;
}

function readPeriod(yearValue: unknown, monthValue: unknown) {
  const year = Number(yearValue);
  const month = Number(monthValue);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new BadRequestException('year is invalid.');
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new BadRequestException('month must be 1 to 12.');
  return { year, month };
}

function readOptionalPeriod(yearText: string, monthText: string): { year?: number; month?: number } {
  if (!yearText.trim() && !monthText.trim()) return {};
  return readPeriod(yearText, monthText);
}
