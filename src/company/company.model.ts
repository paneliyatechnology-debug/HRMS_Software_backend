export interface CompanyIndustry {
  code: string;
  name: string;
  layout: string;
  modules: { key: string; label: string }[];
}

export type CompanyStatus = 'Active' | 'Inactive' | 'Pending' | 'Rejected';

export interface CompanyRecord {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  gstNumber: string | null;
  industrySector: string | null;
  industryId: string | null;
  industry: CompanyIndustry | null;
  state: string | null;
  city: string | null;
  address: string | null;
  status: CompanyStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CompanyRegisterInput {
  companyName: string;
  email: string;
  phone?: string | null;
  gstNumber?: string | null;
  industrySector?: string | null;
  state?: string | null;
  city?: string | null;
  address?: string | null;
  firstName: string;
  lastName: string;
}
