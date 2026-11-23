export const PLAN_STATUSES = ['Active', 'Inactive'] as const;
export const PREMIUM_ORDER_STATUSES = ['Pending', 'Active', 'Cancelled', 'Expired'] as const;

export type PlanStatus = (typeof PLAN_STATUSES)[number];
export type PremiumOrderStatus = (typeof PREMIUM_ORDER_STATUSES)[number];

export interface PlanRecord {
  id: string;
  name: string;
  price: number;
  durationMonths: number;
  description: string | null;
  status: PlanStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PremiumOrderRecord {
  id: string;
  companyId: string;
  companyName: string | null;
  planId: string;
  planName: string;
  price: number;
  durationMonths: number;
  status: PremiumOrderStatus;
  startsOn: string | null;
  endsOn: string | null;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  createdAt: string;
  updatedAt: string;
}
