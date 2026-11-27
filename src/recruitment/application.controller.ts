import { BadRequestException, Body, Controller, Get, Header, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { indiaToday, isRealDate } from '../attendance/attendance.logic.js';
import { CloudinaryService } from '../service/cloudinary.service.js';
import { MailService } from '../service/mail.service.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { actorOf, companyFor } from './recruitment.access.js';
import { APPLICATION_STATUSES, EMPLOYMENT_TYPES, type ApplicationStatus, type EmploymentType } from './recruitment.model.js';
import { buildOfferPdf } from './offer-letter.js';
import { RecruitmentService } from './recruitment.service.js';

@Controller('applications')
export class ApplicationController {
  constructor(
    private readonly recruitment: RecruitmentService,
    private readonly files: CloudinaryService,
    private readonly mail: MailService,
  ) {}

  @Get('verify')
  @Header('Content-Type', 'text/html')
  async verifyEmail(@Query('token') token = '') {
    const result = await this.recruitment.verifyOfferEmail(token);
    return verifiedPage(result.candidateName, result.companyName, result.already);
  }

  @Get()
  @UseGuards(AccessTokenGuard)
  list(
    @Req() request: Request,
    @Query('page') page = '1',
    @Query('limit') limit = '10',
    @Query('openingId') openingId = '',
    @Query('status') status = '',
  ) {
    return this.page(request, page, limit, openingId, status);
  }

  @Get('selected')
  @UseGuards(AccessTokenGuard)
  selected(@Req() request: Request, @Query('page') page = '1', @Query('limit') limit = '10', @Query('openingId') openingId = '') {
    return this.page(request, page, limit, openingId, 'Selected');
  }

  @Patch(':id/status')
  @UseGuards(AccessTokenGuard)
  async updateStatus(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const status = readStatus(body.status);
    const interviewerId = String(body.interviewerId || '').trim();
    const application = await this.recruitment.updateStatus(await companyFor(actorOf(request)), id, status, interviewerId || undefined);
    return { message: 'Application status updated.', application };
  }

  @Get(':id/offer')
  @UseGuards(AccessTokenGuard)
  async offerForm(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const application = await this.selectedApplication(await companyFor(actor), id);
    const opening = await this.recruitment.getOpening(application.companyId, application.openingId);
    return {
      application: {
        id: application.id,
        name: `${application.firstName} ${application.lastName}`.trim(),
        email: application.email,
        phone: application.phone,
        openingTitle: application.openingTitle,
        status: application.status,
      },
      defaults: {
        designation: opening.title,
        location: opening.location,
        employmentType: opening.employmentType,
        joiningDate: indiaToday(),
      },
      offer: application.offer,
    };
  }

  @Get(':id/employee')
  @UseGuards(AccessTokenGuard)
  async employeeForm(@Param('id') id: string, @Req() request: Request) {
    const application = await this.recruitment.assertReadyToHire(await companyFor(actorOf(request)), id);
    const offer = application.offer;
    if (!offer) throw new BadRequestException('Send the offer letter before adding this candidate.');
    return {
      message: 'Add employee form.',
      createUser: {
        method: 'POST',
        url: '/api/users',
        body: {
          applicationId: application.id,
          firstName: application.firstName,
          lastName: application.lastName,
          email: application.email,
          phone: application.phone,
          role: 'EMPLOYEE',
          status: 'Active',
          salary: {
            basicSalary: offer.basicSalary,
            hra: offer.hra,
            allowances: offer.allowances,
            bonus: offer.bonus,
            deductions: offer.deductions,
            effectiveFrom: offer.joiningDate,
          },
        },
      },
    };
  }

  @Post(':id/offer')
  @UseGuards(AccessTokenGuard)
  async sendOffer(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await companyFor(actor);
    const application = await this.selectedApplication(companyId, id);
    const opening = await this.recruitment.getOpening(companyId, application.openingId);
    const form = readOffer(body, {
      designation: opening.title,
      location: opening.location,
      employmentType: opening.employmentType,
    });
    const candidateName = `${application.firstName} ${application.lastName}`.trim();
    const issuedByName = `${actor.firstName} ${actor.lastName}`.trim();
    const issuedByRole = actor.role === 'HR' ? 'HR' : 'Admin';
    const companyName = opening.companyName || 'Company';
    if (application.hiredUserId) throw new BadRequestException('This candidate is already an employee.');
    const pdfName = `Offer-${candidateName.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`;
    const pdf = await buildOfferPdf({
      companyName,
      candidateName,
      email: application.email,
      phone: application.phone,
      designation: form.designation,
      joiningDate: form.joiningDate,
      location: form.location,
      employmentType: form.employmentType,
      reportingTo: form.reportingTo,
      basicSalary: form.basicSalary,
      hra: form.hra,
      allowances: form.allowances,
      bonus: form.bonus,
      deductions: form.deductions,
      monthlySalary: form.monthlySalary,
      netSalary: form.netSalary,
      issuedOn: indiaToday(),
      issuedByName,
      issuedByRole,
    });
    const verificationToken = crypto.randomUUID();
    const verifyLink = `${request.protocol}://${request.get('host')}/api/applications/verify?token=${verificationToken}`;
    const pdfUrl = await this.files.uploadPdf(pdf, pdfName);
    try {
      await this.mail.sendOfferLetter(application.email, candidateName, companyName, form.designation, pdf, pdfName, verifyLink);
    } catch {
      throw new BadRequestException('Offer email could not be sent.');
    }
    const offer = await this.recruitment.saveOffer({
      companyId,
      applicationId: application.id,
      openingId: application.openingId,
      candidateName,
      email: application.email,
      designation: form.designation,
      joiningDate: form.joiningDate,
      location: form.location,
      employmentType: form.employmentType,
      reportingTo: form.reportingTo,
      basicSalary: form.basicSalary,
      hra: form.hra,
      allowances: form.allowances,
      bonus: form.bonus,
      deductions: form.deductions,
      monthlySalary: form.monthlySalary,
      netSalary: form.netSalary,
      pdfUrl,
      pdfName,
      sentBy: actor.id,
      sentByName: issuedByName,
      sentByRole: issuedByRole,
      verificationToken,
    });
    return { message: 'Offer letter sent.', offer };
  }

  @Get(':id')
  @UseGuards(AccessTokenGuard)
  async findOne(@Param('id') id: string, @Req() request: Request) {
    return this.recruitment.getApplication(await companyFor(actorOf(request), 'view'), id);
  }

  private async page(request: Request, page: string, limit: string, openingId: string, status: string) {
    const companyId = await companyFor(actorOf(request), 'view');
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(limit) || 10));
    return this.recruitment.listApplications(companyId, pageNumber, pageSize, {
      openingId: openingId.trim() || undefined,
      status: readStatusFilter(status),
    });
  }

  private async selectedApplication(companyId: string, id: string) {
    const application = await this.recruitment.getApplication(companyId, id);
    if (application.status !== 'Selected') throw new BadRequestException('Offer letter can be sent only after the candidate is Selected.');
    return application;
  }
}

function verifiedPage(name: string, companyName: string, already: boolean) {
  const heading = already ? 'Email already verified' : 'Email verified';
  const text = already
    ? `${escapeHtml(name)}, your email was already verified. ${escapeHtml(companyName)} HR can add you as an employee.`
    : `${escapeHtml(name)}, your email is verified. ${escapeHtml(companyName)} HR can now add you as an employee.`;
  return `<!DOCTYPE html>
<html>
  <body style="margin:0;background:#f4f7f5;font-family:Arial,sans-serif;">
    <div style="max-width:460px;margin:48px auto;background:#fff;border:1px solid #e6eee9;border-radius:16px;padding:28px;">
      <h1 style="margin:0 0 8px;color:#1b4332;font-size:22px;">${heading}</h1>
      <p style="margin:0;color:#52606d;font-size:14px;">${text}</p>
    </div>
  </body>
</html>`;
}

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function readStatus(value: unknown): ApplicationStatus {
  const status = String(value || '');
  if (!APPLICATION_STATUSES.includes(status as ApplicationStatus)) {
    throw new BadRequestException('status must be Applied, Shortlisted, Interview, Selected, or Rejected.');
  }
  return status as ApplicationStatus;
}

function readStatusFilter(value: string) {
  if (!value.trim()) return undefined;
  return readStatus(value);
}

function readOffer(body: Record<string, unknown>, defaults: { designation: string; location: string | null; employmentType: EmploymentType }) {
  const designation = String(body.designation || defaults.designation || '').trim();
  const joiningDate = String(body.joiningDate || '').trim();
  const locationText = body.location == null || body.location === '' ? defaults.location : String(body.location).trim();
  const employmentType = body.employmentType == null || body.employmentType === '' ? defaults.employmentType : readEmployment(body.employmentType);
  const reportingTo = String(body.reportingTo || '').trim();
  if (!designation || designation.length > 120) throw new BadRequestException('designation is required.');
  if (!isRealDate(joiningDate)) throw new BadRequestException('joiningDate must be YYYY-MM-DD.');
  if (locationText && locationText.length > 120) throw new BadRequestException('location must be 120 characters or less.');
  if (reportingTo.length > 120) throw new BadRequestException('reportingTo must be 120 characters or less.');
  const basicSalary = readMoney(body.basicSalary, 'basicSalary', true);
  const hra = readMoney(body.hra, 'hra', false);
  const allowances = readMoney(body.allowances, 'allowances', false);
  const bonus = readMoney(body.bonus, 'bonus', false);
  const deductions = readMoney(body.deductions, 'deductions', false);
  const monthlySalary = money(basicSalary + hra + allowances + bonus);
  if (deductions > monthlySalary) throw new BadRequestException('deductions cannot be more than basicSalary + hra + allowances + bonus.');
  return {
    designation,
    joiningDate,
    location: locationText || null,
    employmentType,
    reportingTo: reportingTo || null,
    basicSalary,
    hra,
    allowances,
    bonus,
    deductions,
    monthlySalary,
    netSalary: money(monthlySalary - deductions),
  };
}

function readEmployment(value: unknown): EmploymentType {
  const text = String(value);
  if (!EMPLOYMENT_TYPES.includes(text as EmploymentType)) {
    throw new BadRequestException('employmentType must be Full Time, Part Time, Contract, or Intern.');
  }
  return text as EmploymentType;
}

function readMoney(value: unknown, field: string, required: boolean) {
  if (value == null || value === '') {
    if (required) throw new BadRequestException(`${field} is required.`);
    return 0;
  }
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 100000000) {
    throw new BadRequestException(`${field} must be a number from 0 to 100000000.`);
  }
  if (required && amount <= 0) throw new BadRequestException(`${field} must be greater than 0.`);
  return money(amount);
}

function money(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
