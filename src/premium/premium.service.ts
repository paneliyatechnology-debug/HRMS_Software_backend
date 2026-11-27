import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { indiaToday } from '../attendance/attendance.logic.js';
import { db } from '../config/database.js';
import { ALL_PLAN_FEATURE_KEYS, PLAN_FEATURES, type PlanFeatureKey, type PlanRecord, type PlanStatus, type PremiumOrderRecord, type PremiumOrderStatus } from './premium.model.js';

interface PlanRow extends RowDataPacket {
  id: string;
  name: string;
  price: number | string;
  durationMonths: number;
  description: string | null;
  features?: string | null;
  status: PlanStatus;
  createdAt: Date;
  updatedAt: Date;
}

interface OrderRow extends PlanRow {
  companyId: string;
  companyName: string | null;
  planId: string;
  planName: string;
  startsOn: string | null;
  endsOn: string | null;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
}

const money = (value: number | string) => Math.round(Number(value) * 100) / 100;

const parseFeatures = (raw?: string | null): PlanFeatureKey[] => {
  if (!raw) return [...ALL_PLAN_FEATURE_KEYS];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...ALL_PLAN_FEATURE_KEYS];
    const allowed = new Set<string>(ALL_PLAN_FEATURE_KEYS);
    return parsed.filter((item): item is PlanFeatureKey => typeof item === 'string' && allowed.has(item));
  } catch {
    return [...ALL_PLAN_FEATURE_KEYS];
  }
};

const toPlan = (row: PlanRow): PlanRecord => ({
  id: row.id,
  name: row.name,
  price: money(row.price),
  durationMonths: Number(row.durationMonths),
  description: row.description,
  features: parseFeatures(row.features),
  status: row.status,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

const toOrder = (row: OrderRow): PremiumOrderRecord => ({
  id: row.id,
  companyId: row.companyId,
  companyName: row.companyName,
  planId: row.planId,
  planName: row.planName,
  price: money(row.price),
  durationMonths: Number(row.durationMonths),
  status: row.status as PremiumOrderStatus,
  startsOn: row.startsOn,
  endsOn: row.endsOn,
  razorpayOrderId: row.razorpayOrderId ?? null,
  razorpayPaymentId: row.razorpayPaymentId ?? null,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

const ORDER_SELECT = `SELECT o.id, o.companyId, c.name AS companyName, o.planId, o.planName, o.price, o.durationMonths,
  o.status, DATE_FORMAT(o.startsOn, '%Y-%m-%d') AS startsOn, DATE_FORMAT(o.endsOn, '%Y-%m-%d') AS endsOn,
  o.razorpayOrderId, o.razorpayPaymentId, o.createdAt, o.updatedAt
  FROM premium_orders o
  LEFT JOIN companies c ON c.id = o.companyId`;

@Injectable()
export class PremiumService {
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS plans (
        id VARCHAR(36) NOT NULL,
        name VARCHAR(80) NOT NULL,
        price DECIMAL(10,2) NOT NULL,
        durationMonths INT NOT NULL,
        description VARCHAR(255) NULL,
        features TEXT NULL,
        status ENUM('Active','Inactive') NOT NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_plans_name (name)
      )
    `);
    try {
      await db.query('ALTER TABLE plans ADD COLUMN features TEXT NULL AFTER description');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS premium_orders (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        planId VARCHAR(36) NOT NULL,
        planName VARCHAR(80) NOT NULL,
        price DECIMAL(10,2) NOT NULL,
        durationMonths INT NOT NULL,
        status ENUM('Pending','Active','Cancelled','Expired') NOT NULL,
        startsOn DATE NULL,
        endsOn DATE NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_premium_company (companyId, status)
      )
    `);
    const columns = [
      'ADD COLUMN razorpayOrderId VARCHAR(40) NULL AFTER endsOn',
      'ADD COLUMN razorpayPaymentId VARCHAR(40) NULL AFTER razorpayOrderId',
      'ADD COLUMN reminderSentAt DATETIME NULL AFTER razorpayPaymentId',
    ];
    for (const column of columns) {
      try {
        await db.query(`ALTER TABLE premium_orders ${column}`);
      } catch (error: any) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
    try {
      await db.query('ALTER TABLE premium_orders ADD UNIQUE KEY uq_premium_razorpay_order (razorpayOrderId)');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_KEYNAME') throw error;
    }
    const [rows] = await db.query<RowDataPacket[]>('SELECT id FROM plans LIMIT 1');
    if (rows[0]) return;
    const now = new Date();
    await db.query(
      'INSERT INTO plans (id, name, price, durationMonths, description, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['premium-plan-default', 'Premium', 999, 1, 'Premium company plan', 'Active', now, now],
    );
  }

  async listPlans(includeInactive: boolean) {
    const [rows] = await db.query<PlanRow[]>(
      `SELECT id, name, price, durationMonths, description, features, status, createdAt, updatedAt
       FROM plans ${includeInactive ? '' : "WHERE status = 'Active'"} ORDER BY price, name`,
    );
    return { data: rows.map(toPlan) };
  }

  async createPlan(input: { name: string; price: number; durationMonths: number; description: string | null; features: PlanFeatureKey[] }): Promise<PlanRecord> {
    await this.assertPlanNameFree(input.name);
    const now = new Date();
    const id = randomUUID();
    await db.query(
      'INSERT INTO plans (id, name, price, durationMonths, description, features, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, input.name, input.price, input.durationMonths, input.description, JSON.stringify(input.features), 'Active', now, now],
    );
    return this.findPlan(id);
  }

  async updatePlan(
    id: string,
    input: { name: string; price: number; durationMonths: number; description: string | null; features: PlanFeatureKey[]; status: PlanStatus },
  ): Promise<PlanRecord> {
    await this.findPlan(id);
    await this.assertPlanNameFree(input.name, id);
    await db.query(
      'UPDATE plans SET name = ?, price = ?, durationMonths = ?, description = ?, features = ?, status = ?, updatedAt = ? WHERE id = ?',
      [input.name, input.price, input.durationMonths, input.description, JSON.stringify(input.features), input.status, new Date(), id],
    );
    return this.findPlan(id);
  }

  async deletePlan(id: string) {
    await this.findPlan(id);
    const [used] = await db.query<RowDataPacket[]>('SELECT id FROM premium_orders WHERE planId = ? LIMIT 1', [id]);
    if (used[0]) throw new BadRequestException('This plan is used on a premium order.');
    await db.query('DELETE FROM plans WHERE id = ?', [id]);
  }

  async companyFeatures(companyId: string | null): Promise<{ premium: boolean; expired: boolean; planName: string | null; features: PlanFeatureKey[] }> {
    if (!companyId) return { premium: false, expired: false, planName: null, features: [] };
    await this.expireDue(companyId);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT o.planName, p.features
       FROM premium_orders o
       LEFT JOIN plans p ON p.id = o.planId
       WHERE o.companyId = ? AND o.status = 'Active'
       ORDER BY o.createdAt DESC LIMIT 1`,
      [companyId],
    );
    if (!rows[0]) {
      const [expiredRows] = await db.query<RowDataPacket[]>(
        "SELECT planName FROM premium_orders WHERE companyId = ? AND status = 'Expired' ORDER BY endsOn DESC, createdAt DESC LIMIT 1",
        [companyId],
      );
      return {
        premium: false,
        expired: Boolean(expiredRows[0]),
        planName: expiredRows[0]?.planName ? String(expiredRows[0].planName) : null,
        features: [],
      };
    }
    return {
      premium: true,
      expired: false,
      planName: rows[0].planName ? String(rows[0].planName) : null,
      features: parseFeatures(rows[0].features ? String(rows[0].features) : null),
    };
  }

  async featureBlockMessage(companyId: string | null, feature: PlanFeatureKey): Promise<string | null> {
    const blocked = await this.blockMessage(companyId);
    if (blocked) return blocked;
    const active = await this.companyFeatures(companyId);
    if (active.features.includes(feature)) return null;
    const label = PLAN_FEATURES.find((item) => item.key === feature)?.label || feature;
    return `Your ${active.planName || 'current'} plan does not include ${label}. Please upgrade your plan.`;
  }

  async current(companyId: string) {
    await this.expireDue(companyId);
    const [rows] = await db.query<OrderRow[]>(
      `${ORDER_SELECT} WHERE o.companyId = ? AND o.status IN ('Pending','Active') ORDER BY FIELD(o.status, 'Active', 'Pending'), o.createdAt DESC LIMIT 1`,
      [companyId],
    );
    const order = rows[0] ? toOrder(rows[0]) : null;
    if (order) {
      const active = order.status === 'Active' ? await this.companyFeatures(companyId) : { features: [] as PlanFeatureKey[] };
      return {
        premium: order.status === 'Active',
        expired: false,
        planName: order.status === 'Active' ? order.planName : null,
        startsOn: order.status === 'Active' ? order.startsOn : null,
        endsOn: order.status === 'Active' ? order.endsOn : null,
        features: active.features,
        order,
      };
    }
    const [expiredRows] = await db.query<OrderRow[]>(
      `${ORDER_SELECT} WHERE o.companyId = ? AND o.status = 'Expired' ORDER BY o.endsOn DESC, o.createdAt DESC LIMIT 1`,
      [companyId],
    );
    const expired = expiredRows[0] ? toOrder(expiredRows[0]) : null;
    return {
      premium: false,
      expired: Boolean(expired),
      planName: expired?.planName ?? null,
      startsOn: expired?.startsOn ?? null,
      endsOn: expired?.endsOn ?? null,
      features: [] as PlanFeatureKey[],
      order: expired,
    };
  }

  async blockMessage(companyId: string | null) {
    if (!companyId) return 'Please purchase a plan to continue.';
    await this.expireDue(companyId);
    const [active] = await db.query<RowDataPacket[]>(
      "SELECT id FROM premium_orders WHERE companyId = ? AND status = 'Active' LIMIT 1",
      [companyId],
    );
    if (active[0]) return null;
    const [expired] = await db.query<RowDataPacket[]>(
      "SELECT planName FROM premium_orders WHERE companyId = ? AND status = 'Expired' ORDER BY endsOn DESC, createdAt DESC LIMIT 1",
      [companyId],
    );
    if (expired[0]) return `Your ${String(expired[0].planName)} plan has expired. Please purchase a plan to continue.`;
    return 'Please purchase a plan to continue.';
  }

  async sendExpiryReminders(mail: { sendPlanReminder(to: string, companyName: string, planName: string, endsOn: string): Promise<void> }) {
    const tomorrow = addDays(indiaToday(), 1);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT o.id, o.planName, DATE_FORMAT(o.endsOn, '%Y-%m-%d') AS endsOn, c.email, c.name AS companyName
       FROM premium_orders o
       JOIN companies c ON c.id = o.companyId
       WHERE o.status = 'Active' AND o.endsOn = ? AND o.reminderSentAt IS NULL AND c.email IS NOT NULL`,
      [tomorrow],
    );
    let sent = 0;
    for (const row of rows) {
      try {
        await mail.sendPlanReminder(String(row.email), String(row.companyName || 'your company'), String(row.planName), String(row.endsOn));
        await db.query('UPDATE premium_orders SET reminderSentAt = ? WHERE id = ? AND reminderSentAt IS NULL', [new Date(), row.id]);
        sent += 1;
      } catch {
        continue;
      }
    }
    return sent;
  }

  async sellPlan(planId: string, companyId: string): Promise<PremiumOrderRecord> {
    const [companies] = await db.query<RowDataPacket[]>('SELECT id, status FROM companies WHERE id = ? LIMIT 1', [companyId]);
    if (!companies[0]) throw new NotFoundException('Company was not found.');
    if (String(companies[0].status) !== 'Active') throw new BadRequestException('This company is not active.');
    await this.expireDue(companyId);
    const plan = await this.findPlan(planId);
    if (plan.status !== 'Active') throw new BadRequestException('This plan is not available.');
    const [active] = await db.query<RowDataPacket[]>(
      "SELECT id, planId FROM premium_orders WHERE companyId = ? AND status = 'Active' LIMIT 1",
      [companyId],
    );
    if (active[0] && String(active[0].planId) === planId) {
      throw new ConflictException('This company already has an active subscription for this plan.');
    }
    const now = new Date();
    await db.query("UPDATE premium_orders SET status = 'Cancelled', updatedAt = ? WHERE companyId = ? AND status = 'Pending'", [
      now,
      companyId,
    ]);
    await db.query("UPDATE premium_orders SET status = 'Expired', updatedAt = ? WHERE companyId = ? AND status = 'Active'", [
      now,
      companyId,
    ]);
    const startsOn = indiaToday();
    const endsOn = addMonths(startsOn, plan.durationMonths);
    const id = randomUUID();
    await db.query(
      `INSERT INTO premium_orders
        (id, companyId, planId, planName, price, durationMonths, status, startsOn, endsOn, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?, ?)`,
      [id, companyId, plan.id, plan.name, plan.price, plan.durationMonths, startsOn, endsOn, now, now],
    );
    return this.findOrder(id);
  }

  async checkout(companyId: string, planId: string) {
    const { keyId, keySecret } = razorpayConfig();
    await this.expireDue(companyId);
    const plan = await this.findPlan(planId);
    if (plan.status !== 'Active') throw new BadRequestException('This plan is not available.');
    const amount = Math.round(plan.price * 100);
    if (amount < 100) throw new BadRequestException('This plan cannot be purchased online.');
    const [active] = await db.query<RowDataPacket[]>(
      "SELECT id, planId FROM premium_orders WHERE companyId = ? AND status = 'Active' LIMIT 1",
      [companyId],
    );
    if (active[0] && String(active[0].planId) === planId) {
      throw new ConflictException('This company already has an active subscription for this plan.');
    }
    await db.query("UPDATE premium_orders SET status = 'Cancelled', updatedAt = ? WHERE companyId = ? AND status = 'Pending'", [
      new Date(),
      companyId,
    ]);
    const now = new Date();
    const id = randomUUID();
    await db.query(
      `INSERT INTO premium_orders
        (id, companyId, planId, planName, price, durationMonths, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
      [id, companyId, plan.id, plan.name, plan.price, plan.durationMonths, now, now],
    );
    let razorpayOrderId = '';
    try {
      const response = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount,
          currency: 'INR',
          receipt: id,
          notes: { companyId, planId: plan.id, premiumOrderId: id },
        }),
      });
      const payload = (await response.json()) as { id?: string; error?: { description?: string } };
      if (!response.ok || !payload.id) {
        throw new BadRequestException(payload.error?.description || 'Razorpay order could not be created.');
      }
      razorpayOrderId = payload.id;
    } catch (error) {
      await db.query('DELETE FROM premium_orders WHERE id = ? AND status = ?', [id, 'Pending']);
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Razorpay order could not be created.');
    }
    await db.query('UPDATE premium_orders SET razorpayOrderId = ?, updatedAt = ? WHERE id = ?', [razorpayOrderId, new Date(), id]);
    return {
      keyId,
      orderId: razorpayOrderId,
      amount,
      currency: 'INR',
      plan,
      premiumOrder: await this.findOrder(id),
    };
  }

  async verifyPayment(companyId: string, razorpayOrderId: string, razorpayPaymentId: string, razorpaySignature: string) {
    const { keySecret } = razorpayConfig();
    const expected = createHmac('sha256', keySecret).update(`${razorpayOrderId}|${razorpayPaymentId}`).digest('hex');
    const valid = expected.length === razorpaySignature.length && timingSafeEqual(Buffer.from(expected), Buffer.from(razorpaySignature));
    if (!valid) throw new BadRequestException('Payment signature is invalid.');
    const [rows] = await db.query<OrderRow[]>(`${ORDER_SELECT} WHERE o.companyId = ? AND o.razorpayOrderId = ? LIMIT 1`, [
      companyId,
      razorpayOrderId,
    ]);
    if (!rows[0]) throw new NotFoundException('Premium order not found.');
    const current = toOrder(rows[0]);
    if (current.status === 'Active' && current.razorpayPaymentId === razorpayPaymentId) return current;
    if (current.status !== 'Pending') throw new BadRequestException('This payment cannot be applied.');
    const startsOn = indiaToday();
    const endsOn = addMonths(startsOn, current.durationMonths);
    const now = new Date();
    await db.query(
      "UPDATE premium_orders SET status = 'Expired', updatedAt = ? WHERE companyId = ? AND status = 'Active' AND id != ?",
      [now, companyId, current.id],
    );
    await db.query(
      `UPDATE premium_orders
       SET status = 'Active', razorpayPaymentId = ?, startsOn = ?, endsOn = ?, updatedAt = ?
       WHERE id = ? AND status = 'Pending'`,
      [razorpayPaymentId, startsOn, endsOn, now, current.id],
    );
    return this.findOrder(current.id);
  }

  async placeOrder(companyId: string, planId: string): Promise<PremiumOrderRecord> {
    await this.expireDue(companyId);
    const plan = await this.findPlan(planId);
    if (plan.status !== 'Active') throw new BadRequestException('This plan is not available.');
    const [active] = await db.query<RowDataPacket[]>(
      "SELECT id, planId FROM premium_orders WHERE companyId = ? AND status = 'Active' LIMIT 1",
      [companyId],
    );
    if (active[0] && String(active[0].planId) === planId) {
      throw new ConflictException('This company already has an active subscription for this plan.');
    }
    const now = new Date();
    await db.query("UPDATE premium_orders SET status = 'Cancelled', updatedAt = ? WHERE companyId = ? AND status = 'Pending'", [
      now,
      companyId,
    ]);
    const id = randomUUID();
    await db.query(
      `INSERT INTO premium_orders
        (id, companyId, planId, planName, price, durationMonths, status, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
      [id, companyId, plan.id, plan.name, plan.price, plan.durationMonths, now, now],
    );
    return this.findOrder(id);
  }

  async listOrders(companyId?: string) {
    await this.expireDue(companyId);
    const where = companyId ? 'WHERE o.companyId = ?' : '';
    const [rows] = await db.query<OrderRow[]>(`${ORDER_SELECT} ${where} ORDER BY o.createdAt DESC`, companyId ? [companyId] : []);
    return { data: rows.map(toOrder) };
  }

  async updateOrder(id: string, status: 'Active' | 'Cancelled'): Promise<PremiumOrderRecord> {
    const current = await this.findOrder(id);
    const now = new Date();
    if (status === 'Cancelled') {
      if (current.status !== 'Pending' && current.status !== 'Active') {
        throw new BadRequestException('Only a pending or active order can be cancelled.');
      }
      await db.query('UPDATE premium_orders SET status = ?, updatedAt = ? WHERE id = ?', ['Cancelled', now, id]);
      return this.findOrder(id);
    }
    if (current.status !== 'Pending') throw new BadRequestException('Only a pending order can be activated.');
    const startsOn = indiaToday();
    const endsOn = addMonths(startsOn, current.durationMonths);
    await db.query(
      "UPDATE premium_orders SET status = 'Expired', updatedAt = ? WHERE companyId = ? AND status = 'Active' AND id != ?",
      [now, current.companyId, id],
    );
    await db.query('UPDATE premium_orders SET status = ?, startsOn = ?, endsOn = ?, updatedAt = ? WHERE id = ? AND status = ?', [
      'Active',
      startsOn,
      endsOn,
      now,
      id,
      'Pending',
    ]);
    return this.findOrder(id);
  }

  private async findPlan(id: string) {
    const [rows] = await db.query<PlanRow[]>(
      'SELECT id, name, price, durationMonths, description, features, status, createdAt, updatedAt FROM plans WHERE id = ? LIMIT 1',
      [id],
    );
    if (!rows[0]) throw new NotFoundException('Plan not found.');
    return toPlan(rows[0]);
  }

  private async findOrder(id: string) {
    const [rows] = await db.query<OrderRow[]>(`${ORDER_SELECT} WHERE o.id = ? LIMIT 1`, [id]);
    if (!rows[0]) throw new NotFoundException('Premium order not found.');
    return toOrder(rows[0]);
  }

  private async assertPlanNameFree(name: string, exceptId?: string) {
    const [rows] = await db.query<RowDataPacket[]>('SELECT id FROM plans WHERE LOWER(name) = ? LIMIT 1', [name.toLowerCase()]);
    if (rows[0] && String(rows[0].id) !== exceptId) throw new ConflictException('This plan name already exists.');
  }

  private async expireDue(companyId?: string) {
    const today = indiaToday();
    if (companyId) {
      await db.query("UPDATE premium_orders SET status = 'Expired', updatedAt = ? WHERE companyId = ? AND status = 'Active' AND endsOn < ?", [
        new Date(),
        companyId,
        today,
      ]);
      return;
    }
    await db.query("UPDATE premium_orders SET status = 'Expired', updatedAt = ? WHERE status = 'Active' AND endsOn < ?", [new Date(), today]);
  }
}

function razorpayConfig() {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() || '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';
  if (!keyId || !keySecret) throw new BadRequestException('Razorpay is not configured.');
  return { keyId, keySecret };
}

function addDays(start: string, days: number) {
  const [year, month, day] = start.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function addMonths(start: string, months: number) {
  const [year, month, day] = start.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + months, day));
  return date.toISOString().slice(0, 10);
}
