import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ACCESS_DENIED } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { CompanyService } from './company.service.js';

@Controller('companies')
export class CompanyController {
  constructor(private readonly companies: CompanyService) {}

  @Get()
  @UseGuards(AccessTokenGuard)
  list(
    @Req() request: Request,
    @Query('page') page = '1',
    @Query('limit') limit = '10',
    @Query('search') search = '',
    @Query('status') status = '',
  ) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    if (status && !['Active', 'Inactive', 'Pending', 'Rejected'].includes(status)) {
      throw new BadRequestException('status must be Active, Inactive, Pending, or Rejected.');
    }
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(limit) || 10));
    return this.companies.findPage({ page: pageNumber, limit: pageSize, search, status });
  }

  @Patch(':id/status')
  @UseGuards(AccessTokenGuard)
  async updateStatus(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    const status = String(body.status || '').trim();
    if (!['Active', 'Inactive', 'Pending', 'Rejected'].includes(status)) {
      throw new BadRequestException('status must be Active, Inactive, Pending, or Rejected.');
    }
    const company = await this.companies.updateStatus(id, status as 'Active' | 'Inactive' | 'Pending' | 'Rejected');
    return { message: `Company status updated to ${status}.`, company };
  }

  @Delete(':id')
  @UseGuards(AccessTokenGuard)
  async remove(@Param('id') id: string, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    return this.companies.deleteCompany(id);
  }

  @Get('geofence')
  @UseGuards(AccessTokenGuard)
  geofence(@Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
    return this.companies.geofence(actor.companyId);
  }

  @Put('geofence')
  @UseGuards(AccessTokenGuard)
  saveGeofence(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    const companyId = actor.role === 'SUPER_ADMIN' ? String(body.companyId || actor.companyId || '').trim() : actor.companyId || '';
    if (!companyId) throw new BadRequestException('companyId is required.');
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    const radiusMeters = Math.round(Number(body.radiusMeters));
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) throw new BadRequestException('Enter a valid office latitude.');
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) throw new BadRequestException('Enter a valid office longitude.');
    if (!Number.isFinite(radiusMeters) || radiusMeters < 10 || radiusMeters > 5000) {
      throw new BadRequestException('Radius must be between 10 and 5000 meters.');
    }
    const enabled = body.enabled === false || body.enabled === 0 || body.enabled === '0' ? false : true;
    return this.companies.saveGeofence(companyId, { latitude, longitude, radiusMeters, enabled });
  }

  @Post('register')
  async register(@Body() body: Record<string, unknown>) {
    const companyName = String(body.companyName || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const phone = optionalText(body.phone);
    const gstNumber = optionalText(body.gstNumber ?? body.gstin)?.toUpperCase() || null;
    const industrySector = optionalText(body.industry ?? body.industryId ?? body.industryCode ?? body.industrySector);
    const state = optionalText(body.state);
    const city = optionalText(body.city);
    const address = optionalText(body.address ?? body.officeAddress);
    const firstName = String(body.firstName || '').trim();
    const lastName = String(body.lastName || '').trim();

    if (!companyName || !email || !firstName || !lastName || !industrySector) {
      throw new BadRequestException('companyName, email, firstName, lastName, and industry are required.');
    }
    if (!email.includes('@')) {
      throw new BadRequestException('Enter a valid company email.');
    }

    return this.companies.register({
      companyName,
      email,
      phone,
      gstNumber,
      industrySector,
      state,
      city,
      address,
      firstName,
      lastName,
    });
  }
}

function optionalText(value: unknown) {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}
