export interface IndustryModule {
  key: string;
  label: string;
}

export interface IndustryDefinition {
  code: string;
  name: string;
  labels: string[];
  modules: IndustryModule[];
}

export const INDUSTRIES: IndustryDefinition[] = [
  {
    code: 'CORPORATE_IT',
    name: 'IT & Software Services',
    labels: ['Information Technology & Software', 'General Corporate', 'General Corporate / Other'],
    modules: [
      { key: 'employee', label: 'Employee' },
      { key: 'attendance', label: 'Attendance' },
      { key: 'leave', label: 'Leave' },
      { key: 'payroll', label: 'Payroll' },
      { key: 'recruitment', label: 'Recruitment' },
      { key: 'departments', label: 'Departments' },
      { key: 'teams', label: 'Teams' },
      { key: 'tasks', label: 'Tasks' },
    ],
  },
  {
    code: 'MANUFACTURING',
    name: 'Manufacturing & Industrial',
    labels: [],
    modules: [],
  },
  {
    code: 'HOSPITALITY',
    name: 'Hospitality & Services',
    labels: ['Hotel'],
    modules: [],
  },
  {
    code: 'HOSPITAL',
    name: 'Hospital',
    labels: ['Healthcare & Pharma'],
    modules: [],
  },
  {
    code: 'RETAIL',
    name: 'Retail & E-Commerce',
    labels: [],
    modules: [],
  },
  {
    code: 'LOGISTICS',
    name: 'Logistics',
    labels: [],
    modules: [],
  },
  {
    code: 'CONSTRUCTION',
    name: 'Construction & Real Estate',
    labels: [],
    modules: [],
  },
  {
    code: 'FINANCE',
    name: 'Financial & Banking',
    labels: [],
    modules: [],
  },
  {
    code: 'EDUCATION',
    name: 'Education & EdTech',
    labels: [],
    modules: [],
  },
];

export const MODULE_CATALOG: IndustryModule[] = [
  { key: 'employee', label: 'Employee' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'leave', label: 'Leave' },
  { key: 'payroll', label: 'Payroll' },
  { key: 'recruitment', label: 'Recruitment' },
  { key: 'shift', label: 'Shift' },
  { key: 'workforce', label: 'Workforce' },
  { key: 'overtime', label: 'Overtime' },
  { key: 'safety', label: 'Safety' },
  { key: 'staff-scheduling', label: 'Staff Scheduling' },
  { key: 'departments', label: 'Departments' },
  { key: 'teams', label: 'Teams' },
  { key: 'tasks', label: 'Tasks' },
  { key: 'staff', label: 'Staff' },
  { key: 'roster', label: 'Roster/Shift' },
  { key: 'compliance', label: 'Compliance' },
  { key: 'store-employees', label: 'Store-wise Employees' },
  { key: 'target', label: 'Target' },
  { key: 'incentive', label: 'Incentive' },
  { key: 'driver-staff', label: 'Driver/Staff' },
  { key: 'route-allocation', label: 'Work/Route allocation' },
  { key: 'performance', label: 'Performance' },
];

export function matchIndustry(value?: string | null) {
  const text = value?.trim().toLowerCase();
  if (!text) return null;
  return (
    INDUSTRIES.find(
      (industry) =>
        industry.code.toLowerCase() === text ||
        industry.name.toLowerCase() === text ||
        industry.labels.some((label) => label.toLowerCase() === text),
    ) || null
  );
}
