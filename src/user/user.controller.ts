import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Header, NotFoundException, Optional, Param, Patch, Post, Query, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { assertRole, pickPrimaryRole, UserService } from './user.service.js';
import type { UserStatus } from './user.model.js';
import { ACCESS_SECONDS, clearAuthCookies, REFRESH_COOKIE, setAuthCookies } from './user.token.js';
import { AccessTokenGuard } from './user.guard.js';
import { MailService } from '../service/mail.service.js';
import { ACCESS_DENIED, assertAccess, PERMISSIONS, permissionsForUser, ROLE_PERMISSIONS } from '../permission/permission.model.js';
import { CompanyService } from '../company/company.service.js';
import { CloudinaryService } from '../service/cloudinary.service.js';
import { ManagerService } from '../manager/manager.service.js';
import { assertSalaryWriter, PayrollService, readSalaryFromBody } from '../payroll/payroll.service.js';
import { PAYROLL_ROLES } from '../payroll/payroll.model.js';
import { RecruitmentService } from '../recruitment/recruitment.service.js';
import { FaceServiceClient } from '../attendance/face-service.client.js';
import { TeamChatGateway } from '../chat/chat.gateway.js';
import { renderResetPasswordForm, renderResetPasswordSuccess } from './reset-password.template.js';
import { PremiumService } from '../premium/premium.service.js';
import { ResignationService } from '../resignation/resignation.service.js';
import type { UserRecord } from './user.model.js';

@Controller('users')
export class UserController {
  constructor(
    private readonly users: UserService,
    private readonly mail: MailService,
    private readonly companies: CompanyService,
    private readonly photos: CloudinaryService,
    private readonly teams: ManagerService,
    private readonly payroll: PayrollService,
    private readonly recruitment: RecruitmentService,
    private readonly premium: PremiumService,
    private readonly resignations: ResignationService,
    private readonly faceService: FaceServiceClient,
    @Optional() private readonly gateway?: TeamChatGateway,
  ) { }

  @Post()
  @UseGuards(AccessTokenGuard)
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    assertCanManageUsers(actor);
    const firstName = String(body.firstName || '').trim();
    const lastName = String(body.lastName || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const phone = body.phone == null || body.phone === '' ? null : String(body.phone).trim();
    const address = body.address == null || body.address === '' ? null : String(body.address).trim();
    const genderValue = body.gender == null || body.gender === '' ? null : String(body.gender);
    const gender = genderValue === 'Male' || genderValue === 'Female' || genderValue === 'Other' ? genderValue : genderValue ? 'invalid' : null;
    const status = body.status == null ? 'Active' : String(body.status);

    if (!firstName || !lastName || !email) {
      throw new BadRequestException('firstName, lastName, and email are required.');
    }
    if (!email.includes('@')) {
      throw new BadRequestException('Enter a valid email.');
    }
    if (status !== 'Active' && status !== 'Inactive') {
      throw new BadRequestException('Status must be Active or Inactive.');
    }
    if (gender === 'invalid') {
      throw new BadRequestException('Gender must be Male, Female, or Other.');
    }

    const parsedRoles = parseRolesInput(body.roles, body.role);
    const roles: ReturnType<typeof assertRole>[] = parsedRoles.length ? parsedRoles : ['EMPLOYEE'];
    const role = pickPrimaryRole(roles);

    if (actor.role !== 'SUPER_ADMIN' && roles.includes('SUPER_ADMIN')) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
    if (actor.role === 'MANAGER' && (roles.length > 1 || role !== 'EMPLOYEE')) {
      throw new ForbiddenException(ACCESS_DENIED);
    }

    const companyId = actor.role === 'SUPER_ADMIN' ? String(body.companyId || '').trim() : actor.companyId || '';
    if (!companyId) {
      throw new BadRequestException(actor.role === 'SUPER_ADMIN' ? 'companyId is required.' : 'Your account is not linked to a company.');
    }
    const company = await this.companyOrFail(companyId);
    const applicationId = String(body.applicationId || '').trim();
    if (applicationId) {
      if (role !== 'EMPLOYEE') throw new BadRequestException('A verified candidate is added as an employee.');
      await this.recruitment.assertReadyToHire(company.id, applicationId);
    }
    const salaryInput = readSalaryFromBody(body, actor.id, false);
    if (salaryInput && (PAYROLL_ROLES as readonly string[]).includes(role)) assertSalaryWriter(actor.role, role);
    if (actor.role === 'MANAGER') await this.teams.assertNewEmployeeTeam(actor.id, company.id, String(body.teamId || ''));
    const photo = (request as Request & { files?: { photo?: Express.Multer.File[] } }).files?.photo?.[0];
    const avatarUrl = photo ? await this.photos.uploadProfilePhoto(photo) : null;
    const faceDescriptor = body.faceDescriptor ? readFaceDescriptor(body.faceDescriptor) : null;
    const photoLockedRole = role === 'EMPLOYEE' || role === 'HR' || role === 'MANAGER';
    if (photo && photoLockedRole && !faceDescriptor) {
      throw new BadRequestException('A clear face is required in the profile photo.');
    }

    const rawDob = body.dateOfBirth ?? body.dob;
    const dateOfBirth = rawDob ? String(rawDob).trim().slice(0, 10) : null;
    if (dateOfBirth && !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
      throw new BadRequestException('dateOfBirth must be YYYY-MM-DD.');
    }

    const password = createLoginPassword(role);
    const user = await this.users.create({
      firstName,
      lastName,
      email,
      phone,
      gender,
      dateOfBirth,
      address,
      avatarUrl,
      faceDescriptor,
      companyId: company.id,
      password,
      role,
      roles,
      status: status as UserStatus,
    });

    try {
      await this.mail.sendUserLogin(email, firstName, role, company.name, password);
    } catch (error) {
      await this.users.delete(user.id);
      throw error;
    }

    const salary = (PAYROLL_ROLES as readonly string[]).includes(role)
      ? await (salaryInput
        ? this.payroll.createSalary(company.id, user.id, actor.role, salaryInput)
        : this.payroll.ensureBaseSalary(company.id, user.id, actor.id)
      ).catch(async (error: unknown) => {
        await this.users.delete(user.id);
        throw error;
      })
      : null;
    const team = actor.role === 'MANAGER'
      ? await this.teams.placeNewEmployee(actor.id, company.id, user.id, String(body.teamId || ''))
      : null;
    if (applicationId) {
      await this.recruitment.markHired(company.id, applicationId, user.id).catch(async (error) => {
        await this.users.delete(user.id);
        throw error;
      });
    }
    if (photo) {
      try {
        const existing = await this.users.companyEncryptedFaceProfiles(company.id);
        const enrolled = await this.faceService.enroll({
          images: [{ buffer: photo.buffer, mimetype: photo.mimetype }],
          companyId: company.id,
          employeeId: user.id,
          existingCompanyProfiles: existing.map((e) => ({ employeeId: e.id, encryptedEmbeddings: e.encryptedEmbeddings })),
          skipLiveness: true,
        });
        await this.users.saveEncryptedFaceEmbedding(
          user.id,
          company.id,
          enrolled.encryptedEmbeddings,
          enrolled.embeddingVersion,
        );
      } catch {
        // Keep user creation successful; live multi-angle enrollment can also be completed
      }
    }

    return {
      message: team ? 'User created and added under your team. The login password was sent by email.' : 'User created. The login password was sent by email.',
      user,
      team,
      salary,
    };
  }

  @Post('login')
  async login(@Body() body: Record<string, unknown>, @Res({ passthrough: true }) response: Response) {
    const email = String(body.email || '').trim();
    const password = String(body.password || '');
    if (!email || !password) throw new BadRequestException('Email and password are required.');

    const session = await this.users.login(email, password);
    const planMessage = await this.planNotice(session.user);
    const industry = await this.companyIndustry(session.user.companyId);
    setAuthCookies(response, session.accessToken, session.refreshToken);
    return {
      message: 'Logged in. Access and refresh tokens are set in cookies.',
      planRequired: Boolean(planMessage),
      planMessage,
      industry,
      user: session.user,
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      accessTokenExpiresIn: ACCESS_SECONDS,
    };
  }

  @Post('forgot')
  async forgot(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const email = String(body.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) throw new BadRequestException('Enter a valid email.');

    const reset = await this.users.createPasswordReset(email);
    const link = `${request.protocol}://${request.get('host')}/api/users/reset-password?token=${reset.token}`;
    try {
      await this.mail.sendResetLink(reset.user.email, reset.user.firstName, link);
    } catch (error) {
      await this.users.deletePasswordReset(reset.id);
      throw error;
    }

    return { message: 'A password form link was sent to your email.' };
  }

  @Get('reset-password')
  @Header('Content-Type', 'text/html')
  resetForm(@Query('token') token = '') {
    return passwordForm(token, '');
  }

  @Post('reset-password')
  async resetPassword(
    @Body() body: Record<string, unknown> | undefined,
    @Query('token') queryToken = '',
    @Res({ passthrough: true }) response: Response,
  ) {
    const input = body ?? {};
    const token = String(input.token || queryToken || '');
    const password = String(input.password || '');
    const confirmPassword = String(input.confirmPassword || '');
    const contentType = String(response.req.headers['content-type'] || '');
    const fromForm = contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data');

    try {
      if (!token) throw new BadRequestException('Reset link is missing.');
      if (password.length < 6) throw new BadRequestException('Password must be at least 6 characters.');
      if (password !== confirmPassword) throw new BadRequestException('Passwords do not match.');
      await this.users.resetPassword(token, password);
    } catch (error: any) {
      const message = error?.response?.message || error?.message || 'Password was not updated.';
      if (!fromForm) throw error;
      response.status(400).type('html');
      return passwordForm(token, Array.isArray(message) ? message.join(' ') : String(message));
    }

    if (fromForm) {
      response.type('html');
      return passwordSaved();
    }
    return { message: 'Password updated. Sign in with your new password.' };
  }

  @Post('logout')
  async logout(@Body() body: Record<string, unknown>, @Res({ passthrough: true }) response: Response) {
    const refreshToken = response.req.cookies?.[REFRESH_COOKIE] || String(body?.refreshToken || '').trim() || undefined;
    await this.users.logout(refreshToken);
    clearAuthCookies(response);
    return { message: 'Logged out.' };
  }

  @Post('refresh')
  async refresh(@Body() body: Record<string, unknown>, @Res({ passthrough: true }) response: Response) {
    const refreshToken = response.req.cookies?.[REFRESH_COOKIE] || String(body?.refreshToken || '').trim();
    if (!refreshToken) throw new UnauthorizedException('Refresh token cookie is missing.');
    const session = await this.users.refresh(refreshToken);
    const planMessage = await this.planNotice(session.user);
    setAuthCookies(response, session.accessToken);
    return {
      message: 'New access token cookie set.',
      planRequired: Boolean(planMessage),
      planMessage,
      user: session.user,
      accessToken: session.accessToken,
      accessTokenExpiresIn: ACCESS_SECONDS,
    };
  }

  @Get()
  @UseGuards(AccessTokenGuard)
  findAll(
    @Req() request: Request,
    @Query('companyId') companyId = '',
    @Query('page') page = '1',
    @Query('limit') limit = '10',
    @Query('search') search = '',
    @Query('status') status = '',
  ) {
    const actor = (request as Request & { user: UserRecord }).user;
    assertCanManageUsers(actor);
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(limit) || 10));
    const scopedCompanyId = actor.role === 'SUPER_ADMIN' ? companyId.trim() || undefined : actor.companyId || undefined;
    if (actor.role !== 'SUPER_ADMIN' && !scopedCompanyId) {
      return { data: [], page: pageNumber, limit: pageSize, total: 0, totalPages: 1 };
    }
    return this.users.findPage({
      companyId: scopedCompanyId,
      page: pageNumber,
      limit: pageSize,
      search,
      status,
      excludeRoles: actor.role === 'SUPER_ADMIN' ? undefined : ['ADMIN', 'SUPER_ADMIN'],
    });
  }

  @Post('profile/photo')
  @UseGuards(AccessTokenGuard)
  async uploadOwnPhoto(@Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    const photo = (request as Request & { files?: { photo?: Express.Multer.File[] } }).files?.photo?.[0];
    if (!photo) throw new BadRequestException('Profile photo is required.');
    const rawFace = (request.body as Record<string, unknown> | undefined)?.faceDescriptor;
    const adminPhoto = actor.role === 'ADMIN' || actor.role === 'SUPER_ADMIN';
    const faceDescriptor = adminPhoto && !rawFace ? null : readFaceDescriptor(rawFace);
    const avatarUrl = await this.photos.uploadProfilePhoto(photo);
    const user = await this.users.setAvatar(actor.id, avatarUrl, faceDescriptor);
    if (actor.companyId && !adminPhoto) {
      try {
        const existing = await this.users.companyEncryptedFaceProfiles(actor.companyId);
        const enrolled = await this.faceService.enroll({
          images: [{ buffer: photo.buffer, mimetype: photo.mimetype }],
          companyId: actor.companyId,
          employeeId: actor.id,
          existingCompanyProfiles: existing.map((e) => ({ employeeId: e.id, encryptedEmbeddings: e.encryptedEmbeddings })),
          skipLiveness: true,
        });
        await this.users.saveEncryptedFaceEmbedding(actor.id, actor.companyId, enrolled.encryptedEmbeddings, enrolled.embeddingVersion);
      } catch {
        // Live multi-angle /users/face-enroll enforces strict quality/liveness
      }
    }
    return { message: 'Profile photo saved.', avatarUrl, user, photoChangeAllowed: user.photoChangeAllowed };
  }

  @Get('face-health')
  async getFaceServiceHealth() {
    return this.faceService.getHealth();
  }

  @Get('face-status')
  @UseGuards(AccessTokenGuard)
  async getFaceStatus(@Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    return this.users.getFaceBiometricStatus(actor.id);
  }

  @Post('face-enroll')
  @UseGuards(AccessTokenGuard)
  async enrollOwnFace(@Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
    this.faceService.checkRateLimit(`enroll:${actor.id}`, 10, 60_000);
    return this.handleFaceEnroll(actor.id, actor.companyId, request);
  }

  @Post(':id/face-enroll')
  @UseGuards(AccessTokenGuard)
  async enrollEmployeeFace(@Param('id') id: string, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (!canReviewPhotoRequests(actor.role)) throw new ForbiddenException(ACCESS_DENIED);
    if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
    const employee = await this.users.findOne(id);
    if (employee.companyId !== actor.companyId && actor.role !== 'SUPER_ADMIN') {
      throw new NotFoundException('User not found.');
    }
    this.faceService.checkRateLimit(`enroll:${actor.id}`, 15, 60_000);
    return this.handleFaceEnroll(employee.id, employee.companyId || actor.companyId, request);
  }

  @Delete('face-biometrics')
  @UseGuards(AccessTokenGuard)
  async deleteOwnBiometrics(@Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    return this.users.deleteFaceBiometrics(actor.id, actor.companyId || null);
  }

  @Delete(':id/face-biometrics')
  @UseGuards(AccessTokenGuard)
  async deleteEmployeeBiometrics(@Param('id') id: string, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (!canReviewPhotoRequests(actor.role)) throw new ForbiddenException(ACCESS_DENIED);
    const employee = await this.users.findOne(id);
    if (employee.companyId !== actor.companyId && actor.role !== 'SUPER_ADMIN') {
      throw new NotFoundException('User not found.');
    }
    return this.users.deleteFaceBiometrics(employee.id, employee.companyId || null);
  }

  private async handleFaceEnroll(employeeId: string, companyId: string, request: Request) {
    const files = (request as Request & {
      files?: { images?: Express.Multer.File[]; photo?: Express.Multer.File[]; file?: Express.Multer.File[] };
    }).files;
    const uploads = [...(files?.images || []), ...(files?.photo || []), ...(files?.file || [])];
    const body = (request.body || {}) as Record<string, unknown>;
    const samples: Array<{ buffer: Buffer; mimetype?: string }> = uploads.map((f) => ({
      buffer: f.buffer,
      mimetype: f.mimetype,
    }));
    if (!samples.length && Array.isArray(body.imageDataUrls)) {
      for (const raw of body.imageDataUrls.slice(0, 5)) {
        const buf = decodeDataUrl(raw);
        if (buf) samples.push({ buffer: buf, mimetype: 'image/jpeg' });
      }
    }
    if (!samples.length) throw new BadRequestException('At least one live face sample is required.');
    const existing = await this.users.companyEncryptedFaceProfiles(companyId);
    const enrolled = await this.faceService.enroll({
      images: samples,
      companyId,
      employeeId,
      existingCompanyProfiles: existing.map((e) => ({ employeeId: e.id, encryptedEmbeddings: e.encryptedEmbeddings })),
      skipLiveness: String(body.skipLiveness || '') === 'true',
    });
    await this.users.saveEncryptedFaceEmbedding(employeeId, companyId, enrolled.encryptedEmbeddings, enrolled.embeddingVersion);
    return {
      ok: true,
      message: 'Face biometrics enrolled securely.',
      embeddingVersion: enrolled.embeddingVersion,
      sampleCount: enrolled.sampleCount,
      livenessScore: enrolled.livenessScore,
      avgBrightness: enrolled.avgBrightness,
      avgSharpness: enrolled.avgSharpness,
    };
  }

  @Post(':id/photo')
  @UseGuards(AccessTokenGuard)
  async uploadEmployeePhoto(@Param('id') id: string, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (!canReviewPhotoRequests(actor.role)) throw new ForbiddenException(ACCESS_DENIED);
    if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
    const employee = await this.users.findOne(id);
    if (employee.companyId !== actor.companyId && actor.role !== 'SUPER_ADMIN') {
      throw new NotFoundException('User not found.');
    }
    const photo = (request as Request & { files?: { photo?: Express.Multer.File[] } }).files?.photo?.[0];
    if (!photo) throw new BadRequestException('Profile photo is required.');
    const rawFace = (request.body as Record<string, unknown> | undefined)?.faceDescriptor;
    const faceDescriptor = rawFace ? readFaceDescriptor(rawFace) : null;
    const avatarUrl = await this.photos.uploadProfilePhoto(photo);
    const user = await this.users.setEmployeeAvatar(id, avatarUrl, faceDescriptor);
    const targetCompanyId = employee.companyId || actor.companyId;
    if (targetCompanyId) {
      try {
        const existing = await this.users.companyEncryptedFaceProfiles(targetCompanyId);
        const enrolled = await this.faceService.enroll({
          images: [{ buffer: photo.buffer, mimetype: photo.mimetype }],
          companyId: targetCompanyId,
          employeeId: employee.id,
          existingCompanyProfiles: existing.map((e) => ({ employeeId: e.id, encryptedEmbeddings: e.encryptedEmbeddings })),
          skipLiveness: true,
        });
        await this.users.saveEncryptedFaceEmbedding(
          employee.id,
          targetCompanyId,
          enrolled.encryptedEmbeddings,
          enrolled.embeddingVersion,
        );
      } catch {
        // Keep photo upload successful; live multi-angle enrollment can also be completed
      }
    }
    return { message: 'Employee profile photo updated.', avatarUrl, user };
  }

  @Post('profile/photo-request')
  @UseGuards(AccessTokenGuard)
  requestPhotoChange(@Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    return this.users.requestPhotoChange(actor);
  }

  @Get('profile/photo-access')
  @UseGuards(AccessTokenGuard)
  photoAccess(@Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    return this.users.photoAccess(actor);
  }

  @Get('photo-requests')
  @UseGuards(AccessTokenGuard)
  photoRequests(@Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (!canReviewPhotoRequests(actor.role)) throw new ForbiddenException(ACCESS_DENIED);
    if (!actor.companyId) return [];
    return this.users.listPhotoRequests(actor.companyId);
  }

  @Post('photo-requests/:id/approve')
  @UseGuards(AccessTokenGuard)
  approvePhotoRequest(@Param('id') id: string, @Req() request: Request) {
    return this.reviewPhoto(id, request, true);
  }

  @Post('photo-requests/:id/reject')
  @UseGuards(AccessTokenGuard)
  rejectPhotoRequest(@Param('id') id: string, @Req() request: Request) {
    return this.reviewPhoto(id, request, false);
  }

  @Get('access-catalog')
  @UseGuards(AccessTokenGuard)
  accessCatalog(@Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    return { permissions: PERMISSIONS, rolePermissions: ROLE_PERMISSIONS };
  }

  @Get('profile')
  @UseGuards(AccessTokenGuard)
  async profile(@Req() request: Request) {
    const user = (request as Request & { user: UserRecord }).user;
    const permissions = permissionsForUser(user);
    const allowedModules = Array.isArray(user.customModules) ? user.customModules : undefined;
    const industry = await this.companyIndustry(user.companyId);
    const resigned = await this.resignations.isResigned(user.id, user.role);
    const account = { ...user, resigned };
    if (user.role !== 'ADMIN' || !user.companyId) {
      return { user: account, role: user.role, permissions, ...(allowedModules ? { allowedModules } : {}), industry };
    }

    try {
      const company = await this.companies.findOne(user.companyId);
      return { user: account, role: user.role, permissions, ...(allowedModules ? { allowedModules } : {}), company, industry: company.industry };
    } catch {
      return { user: account, role: user.role, permissions, ...(allowedModules ? { allowedModules } : {}), industry };
    }
  }

  @Patch(':id/access')
  @UseGuards(AccessTokenGuard)
  async updateAccess(
    @Param('id') id: string,
    @Body() body: Record<string, unknown> | undefined,
    @Req() request: Request,
  ) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    const user = await this.users.findOne(id);
    if (actor.role !== 'SUPER_ADMIN' && user.companyId !== actor.companyId) throw new NotFoundException('User not found.');
    if (user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    if (actor.id === user.id) throw new BadRequestException('You cannot change your own custom access.');
    if (user.role === 'ADMIN' && actor.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Admin access cannot be restricted.');
    }

    const payload = body ?? {};
    const validPermKeys = new Set(PERMISSIONS.map((p) => p.key));
    const parseList = (val: unknown, label: string): string[] | null | undefined => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      if (Array.isArray(val)) return val.map((item) => String(item).trim()).filter(Boolean);
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (!trimmed || trimmed === 'null') return null;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed === null) return null;
          if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
        } catch {
          return trimmed.split(',').map((item) => item.trim()).filter(Boolean);
        }
      }
      throw new BadRequestException(`${label} must be an array or null.`);
    };

    const customModules = parseList(payload.customModules, 'customModules');
    const customPermissions = parseList(payload.customPermissions, 'customPermissions');
    if (Array.isArray(customPermissions)) {
      const filtered = customPermissions.filter((k) => validPermKeys.has(k));
      const updated = await this.users.updateAccess(id, { customModules, customPermissions: filtered });
      return { message: 'Employee access updated.', user: updated };
    }
    const updated = await this.users.updateAccess(id, { customModules, customPermissions });
    return { message: 'Employee access updated.', user: updated };
  }

  @Patch(':id')
  @UseGuards(AccessTokenGuard)
  async update(@Param('id') id: string, @Body() body: Record<string, unknown> | undefined, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    const input = readUserEdit(body ?? {});
    const user = await this.users.findOne(id);
    if (actor.role !== 'SUPER_ADMIN' && user.companyId !== actor.companyId) throw new NotFoundException('User not found.');
    if (user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    if (input.role && input.role !== user.role) {
      if (actor.id === user.id) throw new BadRequestException('You cannot change your own role.');
      if (input.role === 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
      if (user.role === 'ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    }
    const updated = await this.users.update(id, input);
    if (updated.status === 'Inactive') {
      this.gateway?.pushForceLogout(updated.companyId, updated.id);
    }
    return { message: input.role && input.role !== user.role ? 'User updated. Role changed.' : 'User updated.', user: updated };
  }

  @Delete(':id')
  @UseGuards(AccessTokenGuard)
  async remove(@Param('id') id: string, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    assertCanManageUsers(actor);
    if (actor.id === id) throw new BadRequestException('You cannot delete your own account.');
    const user = await this.users.findOne(id);
    if (actor.role !== 'SUPER_ADMIN' && user.companyId !== actor.companyId) {
      throw new NotFoundException('User not found.');
    }
    assertCanDelete(actor, user);
    await this.users.softDelete(id);
    this.gateway?.pushForceLogout(user.companyId, user.id);
    return { message: 'User deleted.' };
  }

  @Get(':id')
  @UseGuards(AccessTokenGuard)
  async findOne(@Param('id') id: string, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    assertCanManageUsers(actor);
    const user = await this.users.findOne(id);
    if (actor.role !== 'SUPER_ADMIN' && user.companyId !== actor.companyId) {
      throw new NotFoundException('User not found.');
    }
    return user;
  }

  private async companyIndustry(companyId: string | null) {
    if (!companyId) return null;
    try {
      return (await this.companies.findOne(companyId)).industry;
    } catch {
      return null;
    }
  }

  private async planNotice(user: UserRecord) {
    if (!PLAN_LOGIN_ROLES.has(user.role)) return null;
    return this.premium.blockMessage(user.companyId);
  }

  private async companyOrFail(companyId: string) {
    try {
      return await this.companies.findOne(companyId);
    } catch {
      throw new BadRequestException('Company was not found.');
    }
  }

  private reviewPhoto(id: string, request: Request, approve: boolean) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (!canReviewPhotoRequests(actor.role)) throw new ForbiddenException(ACCESS_DENIED);
    if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
    return this.users.reviewPhotoRequest(actor.companyId, id, actor.id, approve);
  }
}

function canReviewPhotoRequests(role: string) {
  return role === 'ADMIN' || role === 'SUPER_ADMIN' || role === 'HR' || role === 'HR_ADMIN' || role === 'COMPANY_ADMIN' || role === 'ORG_ADMIN';
}

const PLAN_LOGIN_ROLES = new Set(['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']);

function parseRolesInput(rawRoles: unknown, rawRole?: unknown): ReturnType<typeof assertRole>[] {
  let list: string[] = [];
  if (Array.isArray(rawRoles)) {
    list = rawRoles.map((item) => String(item).trim()).filter(Boolean);
  } else if (typeof rawRoles === 'string' && rawRoles.trim()) {
    const trimmed = rawRoles.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed.map((item) => String(item).trim()).filter(Boolean);
      } catch {
        list = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
      }
    } else {
      list = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    }
  } else if (rawRole != null && String(rawRole).trim()) {
    list = [String(rawRole).trim()];
  }
  if (!list.length) return [];
  try {
    return Array.from(new Set(list.map((r) => assertRole(r))));
  } catch (error: any) {
    throw new BadRequestException(error.message);
  }
}

function readUserEdit(body: Record<string, unknown>) {
  const input: {
    firstName?: string;
    lastName?: string;
    email?: string;
    phone?: string | null;
    gender?: 'Male' | 'Female' | 'Other' | null;
    dateOfBirth?: string | null;
    address?: string | null;
    role?: ReturnType<typeof assertRole>;
    roles?: ReturnType<typeof assertRole>[];
    status?: UserStatus;
  } = {};
  if (body.firstName != null) {
    const firstName = String(body.firstName).trim();
    if (!firstName) throw new BadRequestException('firstName is required.');
    input.firstName = firstName;
  }
  if (body.lastName != null) {
    const lastName = String(body.lastName).trim();
    if (!lastName) throw new BadRequestException('lastName is required.');
    input.lastName = lastName;
  }
  if (body.email != null) {
    const email = String(body.email).trim().toLowerCase();
    if (!email.includes('@')) throw new BadRequestException('Enter a valid email.');
    input.email = email;
  }
  if (body.phone != null) input.phone = String(body.phone).trim() || null;
  if (body.address != null) input.address = String(body.address).trim() || null;
  if (body.gender != null && body.gender !== '') {
    const gender = String(body.gender);
    if (gender !== 'Male' && gender !== 'Female' && gender !== 'Other') throw new BadRequestException('Gender must be Male, Female, or Other.');
    input.gender = gender;
  }
  if (body.dateOfBirth !== undefined || body.dob !== undefined) {
    const rawDob = body.dateOfBirth ?? body.dob;
    const dob = rawDob ? String(rawDob).trim().slice(0, 10) : null;
    if (dob && !/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
      throw new BadRequestException('dateOfBirth must be YYYY-MM-DD.');
    }
    input.dateOfBirth = dob;
  }
  if (body.status != null) {
    const status = String(body.status);
    if (status !== 'Active' && status !== 'Inactive') throw new BadRequestException('Status must be Active or Inactive.');
    input.status = status;
  }
  if (body.roles !== undefined || body.role != null) {
    const parsed = parseRolesInput(body.roles, body.role);
    if (parsed.length) {
      input.roles = parsed;
      input.role = pickPrimaryRole(parsed);
    }
  }
  if (!Object.keys(input).length) throw new BadRequestException('Nothing to update.');
  return input;
}

function assertCanManageUsers(actor: UserRecord) {
  assertAccess(actor, 'users.manage');
}

function assertCanDelete(actor: UserRecord, user: UserRecord) {
  if (actor.role === 'MANAGER') throw new ForbiddenException(ACCESS_DENIED);
  if (user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
  if (user.role === 'ADMIN' && actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
  if (actor.role === 'HR' && user.role !== 'MANAGER' && user.role !== 'EMPLOYEE') throw new ForbiddenException(ACCESS_DENIED);
}

function passwordForm(token: string, error: string) {
  return renderResetPasswordForm(token, error, escapeHtml);
}

function passwordSaved() {
  return renderResetPasswordSuccess();
}

function readFaceDescriptor(value: unknown) {
  const parsed = typeof value === 'string' ? safeJson(value) : value;
  if (!Array.isArray(parsed) || parsed.length < 64 || parsed.length > 256) {
    throw new BadRequestException('A clear face is required in the profile photo.');
  }
  const numbers = parsed.map((item) => Number(item));
  if (numbers.some((item) => !Number.isFinite(item))) {
    throw new BadRequestException('A clear face is required in the profile photo.');
  }
  return numbers;
}

function safeJson(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function createLoginPassword(role: string) {
  const prefix: Record<string, string> = {
    SUPER_ADMIN: 'Sup',
    ADMIN: 'Adm',
    HR: 'Hrm',
    MANAGER: 'Mgr',
    EMPLOYEE: 'Emp',
  };
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let password = prefix[role] || 'Emp';
  for (const byte of bytes) password += alphabet[byte % alphabet.length];
  return password;
}

function decodeDataUrl(value: unknown): Buffer | null {
  const text = String(value || '').trim();
  const match = text.match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/);
  if (!match) return null;
  try {
    return Buffer.from(match[1], 'base64');
  } catch {
    return null;
  }
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

@Controller('employees')
@UseGuards(AccessTokenGuard)
export class EmployeesDirectoryController {
  constructor(private readonly users: UserService) {}

  @Get('directory')
  async directory(@Req() request: Request, @Query('limit') limit = '100') {
    const actor = (request as Request & { user: UserRecord }).user;
    if (!actor.companyId) {
      return { data: [], total: 0 };
    }
    const pageSize = Math.min(200, Math.max(1, Number(limit) || 100));
    const page = await this.users.findPage({
      companyId: actor.companyId,
      page: 1,
      limit: pageSize,
      excludeRoles: ['SUPER_ADMIN'],
    });
    return {
      data: page.data.map((u) => ({
        id: u.id,
        firstName: u.firstName,
        lastName: u.lastName,
        email: u.email,
        phone: u.phone,
        role: u.role,
        status: u.status,
        avatarUrl: u.avatarUrl,
        companyId: u.companyId,
        companyName: u.companyName,
        createdAt: u.createdAt,
      })),
      total: page.total,
    };
  }
}
