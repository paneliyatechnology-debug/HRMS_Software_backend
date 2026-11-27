import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { assertAccess } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { ALL_PLAN_FEATURE_KEYS, PLAN_FEATURES, PLAN_STATUSES, type PlanFeatureKey, type PlanStatus } from './premium.model.js';
import { PremiumService } from './premium.service.js';

@Controller('plans')
export class PublicPlanController {
  constructor(private readonly premium: PremiumService) {}

  @Get('public')
  catalog() {
    return this.premium.listPlans(false);
  }

  @Get('feature-catalog')
  featureCatalog() {
    return { features: PLAN_FEATURES };
  }
}

@Controller('plans')
@UseGuards(AccessTokenGuard)
export class PlanController {
  constructor(private readonly premium: PremiumService) {}

  @Post()
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    assertAccess(actorOf(request).role, 'plan.manage');
    const plan = await this.premium.createPlan(readPlan(body));
    return { message: 'Plan created.', plan };
  }

  @Get()
  list(@Req() request: Request) {
    assertAccess(actorOf(request).role, 'plan.manage');
    return this.premium.listPlans(true);
  }

  @Post(':id/sell')
  async sell(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    assertAccess(actorOf(request).role, 'plan.manage');
    const companyId = String(body.companyId || '').trim();
    if (!companyId) throw new BadRequestException('companyId is required.');
    const order = await this.premium.sellPlan(id, companyId);
    return { message: 'Plan sold.', order };
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    assertAccess(actorOf(request).role, 'plan.manage');
    const plan = await this.premium.updatePlan(id, { ...readPlan(body), status: readPlanStatus(body.status) });
    return { message: 'Plan updated.', plan };
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() request: Request) {
    assertAccess(actorOf(request).role, 'plan.manage');
    await this.premium.deletePlan(id);
    return { message: 'Plan deleted.' };
  }
}

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

function readPlan(body: Record<string, unknown>) {
  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw new BadRequestException('name must be 2 to 80 characters.');
  const price = Number(body.price);
  if (!Number.isFinite(price) || price < 0 || price > 10000000) throw new BadRequestException('price must be from 0 to 10000000.');
  const durationMonths = Number(body.durationMonths);
  if (!Number.isInteger(durationMonths) || durationMonths < 1 || durationMonths > 36) {
    throw new BadRequestException('durationMonths must be a whole number from 1 to 36.');
  }
  const description = body.description == null || body.description === '' ? null : String(body.description).trim();
  if (description && description.length > 255) throw new BadRequestException('description must be 255 characters or less.');
  const allowedFeatures = new Set<string>(ALL_PLAN_FEATURE_KEYS);
  const features = Array.isArray(body.features)
    ? body.features.filter((item): item is PlanFeatureKey => typeof item === 'string' && allowedFeatures.has(item))
    : [...ALL_PLAN_FEATURE_KEYS];
  return { name, price: Math.round(price * 100) / 100, durationMonths, description, features };
}

function readPlanStatus(value: unknown): PlanStatus {
  const status = String(value || '').trim();
  if (!PLAN_STATUSES.includes(status as PlanStatus)) throw new BadRequestException('status must be Active or Inactive.');
  return status as PlanStatus;
}
