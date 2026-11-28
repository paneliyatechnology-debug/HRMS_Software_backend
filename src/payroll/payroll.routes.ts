import { PayrollController } from './payroll.controller.js';
import { PayrollPdfService } from './payroll-pdf.service.js';
import { PayrollService } from './payroll.service.js';

export const payrollControllers = [PayrollController];
export const payrollProviders = [PayrollService, PayrollPdfService];

