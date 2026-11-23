export const OPENING_STATUSES = ['Open', 'Closed'] as const;
export const EMPLOYMENT_TYPES = ['Full Time', 'Part Time', 'Contract', 'Intern'] as const;
export const APPLICATION_STATUSES = ['Applied', 'Shortlisted', 'Interview', 'Selected', 'Rejected'] as const;

export type OpeningStatus = (typeof OPENING_STATUSES)[number];
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export interface OpeningRecord {
  id: string;
  companyId: string;
  companyName: string | null;
  title: string;
  description: string;
  requirements: string | null;
  location: string | null;
  employmentType: EmploymentType;
  vacancy: number;
  status: OpeningStatus;
  applicationCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicOpening {
  id: string;
  title: string;
  description: string;
  requirements: string | null;
  location: string | null;
  employmentType: EmploymentType;
  vacancy: number;
  status: OpeningStatus;
  companyName: string | null;
}

export interface ApplicationFile {
  id: string;
  label: string;
  fileName: string;
  fileUrl: string;
  mimeType: string;
}

export interface ApplicationRecord {
  id: string;
  companyId: string;
  openingId: string;
  openingTitle: string | null;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  experienceYears: number | null;
  currentCompany: string | null;
  noticePeriod: string | null;
  coverNote: string | null;
  status: ApplicationStatus;
  nextStatuses: ApplicationStatus[];
  interviewerId: string | null;
  interviewerName: string | null;
  offer: OfferRecord | null;
  hiredUserId: string | null;
  resume: ApplicationFile | null;
  documents: ApplicationFile[];
  appliedAt: string;
  updatedAt: string;
}

export interface OfferRecord {
  id: string;
  applicationId: string;
  openingId: string;
  candidateName: string;
  email: string;
  designation: string;
  joiningDate: string;
  location: string | null;
  employmentType: EmploymentType;
  reportingTo: string | null;
  basicSalary: number;
  hra: number;
  allowances: number;
  bonus: number;
  deductions: number;
  monthlySalary: number;
  netSalary: number;
  pdfUrl: string | null;
  pdfName: string;
  sentByName: string;
  sentByRole: string;
  sentAt: string;
  emailVerified: boolean;
  verifiedAt: string | null;
}

export interface ApplicationFileInput {
  label: string;
  fileName: string;
  fileUrl: string;
  mimeType: string;
}
