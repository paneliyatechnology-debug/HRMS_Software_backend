import { CompanyController } from './company.controller.js';
import { CompanyService } from './company.service.js';
import { MailService } from '../service/mail.service.js';

export const companyControllers = [CompanyController];
export const companyProviders = [CompanyService, MailService];
