export const SUPPORT_KINDS = ['Demo', 'Contact'] as const;
export const SUPPORT_STATUSES = ['New', 'Read', 'Closed'] as const;

export type SupportKind = (typeof SUPPORT_KINDS)[number];
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

export interface SupportRecord {
  id: string;
  kind: SupportKind;
  name: string;
  email: string;
  phone: string | null;
  companyName: string | null;
  message: string;
  status: SupportStatus;
  createdAt: string;
  updatedAt: string;
}
