import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ACCESS_DENIED, hasPermission } from '../permission/permission.model.js';
import { PremiumService } from '../premium/premium.service.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { PayrollPdfService } from './payroll-pdf.service.js';
import { PayrollService } from './payroll.service.js';

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

function readPeriod(yearText?: string, monthText?: string) {
  const now = new Date();
  const year = yearText ? Number(yearText) : now.getFullYear();
  const month = monthText ? Number(monthText) : now.getMonth() + 1;
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new BadRequestException('year is invalid.');
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new BadRequestException('month must be 1 to 12.');
  }
  return { year, month };
}

@Controller('payroll')
@UseGuards(AccessTokenGuard)
export class PayrollController {
  constructor(
    private readonly payroll: PayrollService,
    private readonly pdf: PayrollPdfService,
    private readonly premium: PremiumService,
  ) {}

  private async companyFor(actor: UserRecord, ...permissions: Array<'payroll.manage' | 'payroll.own'>) {
    if (!actor.companyId) {
      throw new ForbiddenException('Your account is not linked to a company.');
    }
    const allowed = permissions.some(
      (p) =>
        hasPermission(actor, p) ||
        (p === 'payroll.own' && Array.isArray(actor.customModules) && actor.customModules.includes('payslips')),
    );
    if (!allowed) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
    const blocked = await this.premium.featureBlockMessage(actor.companyId, 'payroll');
    if (blocked) {
      throw new ForbiddenException(blocked);
    }
    return actor.companyId;
  }

  @Get('dashboard')
  async dashboard(@Req() request: Request, @Query('year') year?: string, @Query('month') month?: string) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    const period = readPeriod(year, month);
    return this.payroll.getDashboardSummary(companyId, period.year, period.month);
  }

  @Get('salary-structures')
  async listStructures(@Req() request: Request) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    return { data: await this.payroll.listSalaryStructures(companyId) };
  }

  @Get('salaries')
  async listSalariesAlias(@Req() request: Request) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    return { data: await this.payroll.listSalaryStructures(companyId) };
  }

  @Get('salary-structures/:id/revisions')
  async revisions(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    return { data: await this.payroll.getSalaryRevisions(companyId, id) };
  }

  @Get('salary-structures/:id')
  async getStructure(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    const struct = await this.payroll.getSalaryStructure(companyId, id);
    if (!hasPermission(actor, 'payroll.manage') && struct.userId !== actor.id) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
    return struct;
  }

  @Post('salary-structures')
  async createStructure(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    const saved = await this.payroll.saveSalaryStructure(companyId, actor.id, body as any);
    return { message: 'Salary structure saved.', structure: saved };
  }

  @Put('salary-structures/:id')
  async updateStructure(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    const userId = String(body.userId || id);
    const saved = await this.payroll.saveSalaryStructure(companyId, actor.id, { ...(body as any), userId });
    return { message: 'Salary structure updated.', structure: saved };
  }

  @Put('salaries/:userId')
  async saveSalaryAlias(@Param('userId') userId: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    const saved = await this.payroll.saveSalaryStructure(companyId, actor.id, { ...(body as any), userId });
    return { message: 'Salary structure saved.', salary: saved };
  }

  @Delete('salary-structures/:id')
  async deleteStructure(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    return this.payroll.deleteSalaryStructure(companyId, actor.id, id);
  }

  @Post('salary-structures/:id/hold')
  async holdStructure(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    const hold = body.hold === undefined ? true : Boolean(body.hold);
    const structure = await this.payroll.toggleEmployeeSalaryHold(
      companyId,
      actor.id,
      id,
      hold,
      body.reason ? String(body.reason) : undefined,
    );
    return { message: hold ? 'Employee salary put on hold.' : 'Employee salary hold released.', structure };
  }

  @Get('holds/history')
  async holdHistory(@Req() request: Request, @Query('userId') userId?: string) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    return { data: await this.payroll.getHoldHistory(companyId, userId || undefined) };
  }

  @Get('advances')
  async listAdvances(@Req() request: Request, @Query('userId') userId?: string) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    const ownOnly = !hasPermission(actor, 'payroll.manage');
    return { data: await this.payroll.listAdvances(companyId, ownOnly ? actor.id : userId || undefined) };
  }

  @Post('advances')
  async createAdvance(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    const advance = await this.payroll.createAdvance(companyId, actor.id, {
      userId: String(body.userId || ''),
      amount: Number(body.amount || 0),
      recoveryPerMonth: body.recoveryPerMonth !== undefined ? Number(body.recoveryPerMonth) : undefined,
      advanceDate: body.advanceDate ? String(body.advanceDate) : undefined,
      reason: body.reason ? String(body.reason) : undefined,
    });
    return { message: 'Advance salary recorded.', advance };
  }

  @Post('advances/:id/recover')
  async recoverAdvance(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    const advance = await this.payroll.recoverAdvanceManually(
      companyId,
      actor.id,
      id,
      Number(body.amount || 0),
      body.note ? String(body.note) : undefined,
    );
    return { message: 'Advance recovery recorded.', advance };
  }

  @Get('advances/recoveries')
  async advanceRecoveries(@Req() request: Request, @Query('userId') userId?: string) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    const ownOnly = !hasPermission(actor, 'payroll.manage');
    return { data: await this.payroll.listAdvanceRecoveries(companyId, ownOnly ? actor.id : userId || undefined) };
  }

  @Post('preview')
  async preview(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    const period = readPeriod(
      body.year ? String(body.year) : undefined,
      body.month ? String(body.month) : undefined,
    );
    const userIds = Array.isArray(body.userIds) ? body.userIds.map(String) : undefined;
    return this.payroll.previewPayroll(
      companyId,
      period.year,
      period.month,
      body.periodStart ? String(body.periodStart) : undefined,
      body.periodEnd ? String(body.periodEnd) : undefined,
      userIds,
    );
  }

  @Post('generate')
  async generate(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    const period = readPeriod(
      body.year ? String(body.year) : undefined,
      body.month ? String(body.month) : undefined,
    );
    const userIds = Array.isArray(body.userIds) ? body.userIds.map(String) : undefined;
    return this.payroll.generatePayroll(
      companyId,
      actor.id,
      period.year,
      period.month,
      body.periodStart ? String(body.periodStart) : undefined,
      body.periodEnd ? String(body.periodEnd) : undefined,
      userIds,
    );
  }

  @Post('runs')
  async runsAlias(@Body() body: Record<string, unknown>, @Req() request: Request) {
    return this.generate(body, request);
  }

  @Get('reports/monthly')
  async monthlyReport(@Req() request: Request, @Query('year') year?: string, @Query('month') month?: string) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    const period = readPeriod(year, month);
    return this.payroll.monthlyReport(companyId, period.year, period.month);
  }

  @Get('reports/yearly')
  async yearlyReport(@Req() request: Request, @Query('year') year?: string) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    const period = readPeriod(year, '1');
    return this.payroll.yearlyReport(companyId, period.year);
  }

  @Get('reports/departments')
  async departmentReport(@Req() request: Request, @Query('year') year?: string, @Query('month') month?: string) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    const period = readPeriod(year, month);
    return this.payroll.departmentReport(companyId, period.year, period.month);
  }

  @Get('reports/pf')
  async pfReport(@Req() request: Request, @Query('year') year?: string, @Query('month') month?: string) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    const period = readPeriod(year, month);
    return this.payroll.pfReport(companyId, period.year, period.month);
  }

  @Get('reports/export')
  async exportCsv(
    @Req() request: Request,
    @Res() response: Response,
    @Query('year') year?: string,
    @Query('month') month?: string,
  ) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    const period = readPeriod(year, month);
    const csv = await this.payroll.exportPayrollCsv(companyId, period.year, period.month);
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="payroll-${period.year}-${String(period.month).padStart(2, '0')}.csv"`,
    );
    response.send(csv);
  }

  @Get('payments/history')
  async paymentHistory(@Req() request: Request) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    return { data: await this.payroll.listPaymentHistory(companyId) };
  }

  @Get('bank')
  async getBank(@Req() request: Request, @Query('userId') userId?: string) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    const targetUserId =
      userId && hasPermission(actor, 'payroll.manage') ? userId.trim() : actor.id;
    return this.payroll.bankStatus(companyId, targetUserId);
  }

  @Post('bank')
  async addBank(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    const bank = await this.payroll.addBank(companyId, actor.id, {
      bankName: String(body.bankName || ''),
      accountNumber: String(body.accountNumber || ''),
      ifscCode: String(body.ifscCode || body.ifsc || ''),
      accountHolder: String(body.accountHolder || body.accountHolderName || ''),
    });
    return { message: 'Bank details saved.', bank };
  }

  @Put('bank-date')
  async setBankDate(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    return {
      message: 'Salary date saved.',
      ...(await this.payroll.setBankDate(companyId, String(body.date || ''), actor.id)),
    };
  }

  @Get('payslips')
  async listPayslipsAlias(
    @Req() request: Request,
    @Query('year') year?: string,
    @Query('month') month?: string,
    @Query('mine') mine?: string,
  ) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    const ownOnly = !hasPermission(actor, 'payroll.manage') || mine === '1';
    const [allData, bankInfo] = await Promise.all([
      this.payroll.listPayrolls(companyId, {
        year: year ? Number(year) : undefined,
        month: month ? Number(month) : undefined,
        userId: ownOnly ? actor.id : undefined,
      }),
      this.payroll.bankStatus(companyId, actor.id),
    ]);
    const date = bankInfo.salaryDate ? String(bankInfo.salaryDate).slice(0, 10) : null;
    const today = new Date().toISOString().slice(0, 10);
    const released = Boolean(date && today >= date);
    const data = ownOnly && !hasPermission(actor, 'payroll.manage') && !released
      ? allData.filter((r) => r.status === 'Paid')
      : allData;
    return { data, date, released };
  }

  @Get('employee/:employeeId')
  async byEmployee(@Param('employeeId') employeeId: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    if (!hasPermission(actor, 'payroll.manage') && employeeId !== actor.id) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
    return { data: await this.payroll.listPayrolls(companyId, { userId: employeeId }) };
  }

  @Get()
  async listAll(
    @Req() request: Request,
    @Query('year') year?: string,
    @Query('month') month?: string,
    @Query('status') status?: string,
  ) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    const ownOnly = !hasPermission(actor, 'payroll.manage');
    return {
      data: await this.payroll.listPayrolls(companyId, {
        year: year ? Number(year) : undefined,
        month: month ? Number(month) : undefined,
        status: status || undefined,
        userId: ownOnly ? actor.id : undefined,
      }),
    };
  }

  @Get(':id/versions')
  async versions(@Param('id') id: string, @Req() request: Request) {
    const companyId = await this.companyFor(actorOf(request), 'payroll.manage');
    return { data: await this.payroll.getPayrollVersions(companyId, id) };
  }

  @Get(':id/payslip')
  async downloadPayslip(@Param('id') id: string, @Req() request: Request, @Res() response: Response) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    const record = await this.payroll.getPayrollById(companyId, id);
    if (!hasPermission(actor, 'payroll.manage') && record.userId !== actor.id) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
    const bankInfo = await this.payroll.bankStatus(companyId, record.userId).catch(() => null);
    const bankMeta = bankInfo?.bank
      ? {
          bankName: String(bankInfo.bank.bankName || ''),
          accountNumber: String(bankInfo.bank.accountNumber || ''),
          ifsc: String(bankInfo.bank.ifsc || ''),
        }
      : null;
    const buffer = await this.pdf.generatePayslipPdf(record, bankMeta);
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="payslip-${record.payrollMonth}-${record.userId.slice(0, 8)}.pdf"`,
    );
    response.send(buffer);
  }

  @Get('payslips/:id/pdf')
  async downloadPayslipAlias(@Param('id') id: string, @Req() request: Request, @Res() response: Response) {
    return this.downloadPayslip(id, request, response);
  }

  @Get('payslips/:id')
  async getPayslipById(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    const record = await this.payroll.getPayrollById(companyId, id);
    if (!hasPermission(actor, 'payroll.manage') && record.userId !== actor.id) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
    return record;
  }

  @Get(':id')
  async getOne(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage', 'payroll.own');
    const record = await this.payroll.getPayrollById(companyId, id);
    if (!hasPermission(actor, 'payroll.manage') && record.userId !== actor.id) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
    return record;
  }

  @Post(':id/adjust')
  async adjust(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    const payroll = await this.payroll.adjustPayroll(companyId, actor.id, id, {
      bonus: body.bonus !== undefined ? Number(body.bonus) : undefined,
      otherEarnings: body.otherEarnings !== undefined ? Number(body.otherEarnings) : undefined,
      otherDeductions: body.otherDeductions !== undefined ? Number(body.otherDeductions) : undefined,
      reason: String(body.reason || ''),
    });
    return { message: 'Payroll adjusted.', payroll };
  }

  @Post(':id/approve')
  async approve(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    return { message: 'Payroll approved.', payroll: await this.payroll.approvePayroll(companyId, actor.id, id) };
  }

  @Post(':id/reject')
  async reject(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    return {
      message: 'Payroll rejected.',
      payroll: await this.payroll.rejectPayroll(companyId, actor.id, id, body.reason ? String(body.reason) : undefined),
    };
  }

  @Post(':id/hold')
  async holdRecord(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    return {
      message: 'Payroll put on hold.',
      payroll: await this.payroll.holdPayrollRecord(
        companyId,
        actor.id,
        id,
        true,
        body.reason ? String(body.reason) : undefined,
      ),
    };
  }

  @Post(':id/unhold')
  async unholdRecord(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    return {
      message: 'Payroll hold released.',
      payroll: await this.payroll.holdPayrollRecord(companyId, actor.id, id, false),
    };
  }

  @Post(':id/mark-paid')
  async markPaid(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await this.companyFor(actor, 'payroll.manage');
    const payroll = await this.payroll.markPaid(companyId, actor.id, id, {
      paymentMethod: body?.paymentMethod ? String(body.paymentMethod) : undefined,
      paymentReference: body?.paymentReference ? String(body.paymentReference) : undefined,
      paymentDate: body?.paymentDate ? String(body.paymentDate) : undefined,
      paymentNotes: body?.paymentNotes ? String(body.paymentNotes) : undefined,
    });
    return { message: 'Payroll marked as Paid.', payroll };
  }

  @Post('payslips/:id/paid')
  async markPaidAlias(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    return this.markPaid(id, body, request);
  }
}
