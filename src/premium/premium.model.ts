export const PLAN_STATUSES = ['Active', 'Inactive'] as const;
export const PREMIUM_ORDER_STATUSES = ['Pending', 'Active', 'Cancelled', 'Expired'] as const;

export const PLAN_FEATURES = [
  { key: 'face_clock', label: 'Face Clock Kiosk' },
  { key: 'face_selfie', label: 'Selfie Face Verification' },
  { key: 'payroll', label: 'Payroll & Payslips' },
  { key: 'geofence', label: 'Office Geofence' },
  { key: 'recruitment', label: 'Recruitment & Hiring' },
  { key: 'ai_assistant', label: 'AI Assistant' },
] as const;

export type PlanFeatureKey = (typeof PLAN_FEATURES)[number]['key'];
export const ALL_PLAN_FEATURE_KEYS: PlanFeatureKey[] = PLAN_FEATURES.map((f) => f.key);

export type PlanStatus = (typeof PLAN_STATUSES)[number];
export type PremiumOrderStatus = (typeof PREMIUM_ORDER_STATUSES)[number];

export interface PlanRecord {
  id: string;
  name: string;
  price: number;
  durationMonths: number;
  description: string | null;
  features: PlanFeatureKey[];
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
