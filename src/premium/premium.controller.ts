import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { assertAccess, hasPermission } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { PremiumService } from './premium.service.js';

@Controller('premium')
@UseGuards(AccessTokenGuard)
export class PremiumController {
  constructor(private readonly premium: PremiumService) {}

  @Get()
  current(@Req() request: Request) {
    const actor = actorOf(request);
    return this.premium.current(companyFor(actor, 'premium.manage'));
  }

  @Get('features')
  features(@Req() request: Request) {
    const actor = actorOf(request);
    if (!actor.companyId) return { premium: false, planName: null, features: [] };
    return this.premium.companyFeatures(actor.companyId);
  }

  @Get('plans')
  plans(@Req() request: Request) {
    companyFor(actorOf(request), 'premium.manage');
    return this.premium.listPlans(false);
  }

  @Post('checkout')
  async checkout(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'premium.manage');
    const planId = String(body.planId || '').trim();
    if (!planId) throw new BadRequestException('planId is required.');
    const checkout = await this.premium.checkout(companyId, planId);
    return { message: 'Razorpay order created.', ...checkout };
  }

  @Post('verify')
  async verify(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'premium.manage');
    const razorpayOrderId = String(body.razorpayOrderId || body.razorpay_order_id || '').trim();
    const razorpayPaymentId = String(body.razorpayPaymentId || body.razorpay_payment_id || '').trim();
    const razorpaySignature = String(body.razorpaySignature || body.razorpay_signature || '').trim();
    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      throw new BadRequestException('razorpayOrderId, razorpayPaymentId, and razorpaySignature are required.');
    }
    const order = await this.premium.verifyPayment(companyId, razorpayOrderId, razorpayPaymentId, razorpaySignature);
    return { message: 'Payment verified. Premium is active.', order };
  }

  @Get('orders')
  list(@Req() request: Request) {
    const actor = actorOf(request);
    if (hasPermission(actor.role, 'order.manage')) return this.premium.listOrders();
    return this.premium.listOrders(companyFor(actor, 'premium.manage'));
  }

  @Post('orders')
  async place(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const companyId = companyFor(actorOf(request), 'premium.manage');
    const planId = String(body.planId || '').trim();
    if (!planId) throw new BadRequestException('planId is required.');
    const order = await this.premium.placeOrder(companyId, planId);
    return { message: 'Premium order placed.', order };
  }

  @Patch('orders/:id')
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    assertAccess(actorOf(request).role, 'order.manage');
    const status = String(body.status || '').trim();
    if (status !== 'Active' && status !== 'Cancelled') throw new BadRequestException('status must be Active or Cancelled.');
    const order = await this.premium.updateOrder(id, status);
    return { message: 'Premium order updated.', order };
  }
}

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

function companyFor(actor: UserRecord, key: string) {
  assertAccess(actor.role, key);
  if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
  return actor.companyId;
}
