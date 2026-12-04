import cookieParser from 'cookie-parser';
import express from 'express';
import multer from 'multer';
import { Controller, Get, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { CompanyLiveInterceptor } from './chat/company-live.interceptor.js';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2';
import { db } from './config/database.js';
import { companyControllers, companyProviders } from './company/company.routes.js';
import { CompanyService } from './company/company.service.js';
import { CloudinaryService } from './service/cloudinary.service.js';
import { MailService } from './service/mail.service.js';
import { FcmService } from './service/fcm.service.js';
import { syncPostmanCollection } from './service/postman-sync.js';
import { userControllers, userProviders } from './user/user.routes.js';
import { UserService } from './user/user.service.js';
import { documentControllers, documentProviders } from './document/document.routes.js';
import { DocumentService } from './document/document.service.js';
import { attendanceControllers, attendanceProviders } from './attendance/attendance.routes.js';
import { AttendanceService } from './attendance/attendance.service.js';
import { leaveControllers, leaveProviders } from './leave/leave.routes.js';
import { LeaveService } from './leave/leave.service.js';
import { managerControllers, managerProviders } from './manager/manager.routes.js';
import { ManagerService } from './manager/manager.service.js';
import { payrollControllers, payrollProviders } from './payroll/payroll.routes.js';
import { PayrollService } from './payroll/payroll.service.js';
import { recruitmentControllers, recruitmentProviders } from './recruitment/recruitment.routes.js';
import { RecruitmentService } from './recruitment/recruitment.service.js';
import { premiumControllers, premiumProviders } from './premium/premium.routes.js';
import { PremiumService } from './premium/premium.service.js';
import { supportControllers, supportProviders } from './support/support.routes.js';
import { SupportService } from './support/support.service.js';
import { industryControllers } from './industry/industry.routes.js';
import { ensureIndustries } from './industry/industry.service.js';
import { chatControllers, chatProviders } from './chat/chat.routes.js';
import { ChatService } from './chat/chat.service.js';
import { noticeControllers, noticeProviders } from './notice/notice.routes.js';
import { NoticeService } from './notice/notice.service.js';
import { resignationControllers, resignationProviders } from './resignation/resignation.routes.js';
import { dashboardControllers, dashboardProviders } from './dashboard/dashboard.routes.js';
import { ResignationService } from './resignation/resignation.service.js';
import { aiControllers, aiProviders } from './ai-assistant/ai.routes.js';
import { AiAuditService } from './ai-assistant/ai-audit.service.js';
import { IoAdapter } from '@nestjs/platform-socket.io';

@Controller()
class AppController {
  @Get()
  root() {
    return { ok: true, service: 'HRMS API' };
  }

  @Get('health')
  async health() {
    const [rows] = await db.query<RowDataPacket[]>('SELECT 1 AS ok');
    return {
      ok: rows[0]?.ok === 1,
      database: rows[0]?.ok === 1 ? 'connected' : 'error',
    };
  }
}

@Module({
  controllers: [AppController, ...userControllers, ...companyControllers, ...industryControllers, ...documentControllers, ...attendanceControllers, ...leaveControllers, ...managerControllers, ...payrollControllers, ...recruitmentControllers, ...premiumControllers, ...supportControllers, ...chatControllers, ...noticeControllers, ...resignationControllers, ...dashboardControllers, ...aiControllers],
  providers: [...userProviders, ...companyProviders, ...documentProviders, ...attendanceProviders, ...leaveProviders, ...managerProviders, ...payrollProviders, ...recruitmentProviders, ...premiumProviders, ...supportProviders, ...chatProviders, ...noticeProviders, ...resignationProviders, ...dashboardProviders, ...aiProviders, CloudinaryService, { provide: APP_INTERCEPTOR, useClass: CompanyLiveInterceptor }],
})
class AppModule { }

async function bootstrap() {
  const connection = await db.getConnection();
  console.log('Database connected');
  connection.release();

  const mail = new MailService();
  const users = new UserService();
  await users.ensureTable();
  await users.ensureSuperAdmin(mail);
  const companies = new CompanyService(users, mail);
  await companies.ensureTable();
  await ensureIndustries();
  const documents = new DocumentService();
  await documents.ensureTable();
  const attendance = new AttendanceService();
  await attendance.ensureTable();
  const leaves = new LeaveService();
  await leaves.ensureTable();
  const manager = new ManagerService();
  await manager.ensureTable();
  const payroll = new PayrollService();
  await payroll.ensureTable();
  const recruitment = new RecruitmentService();
  await recruitment.ensureTable();
  const premium = new PremiumService();
  await premium.ensureTable();
  const support = new SupportService();
  await support.ensureTable();
  const chat = new ChatService();
  await chat.ensureTable();
  const notices = new NoticeService();
  await notices.ensureTable();
  const fcm = new FcmService();
  await fcm.ensureTable();
  const resignations = new ResignationService();
  await resignations.ensureTable();
  const aiAudit = new AiAuditService();
  await aiAudit.ensureTable();
  const remindPlans = async () => {
    try {
      await premium.sendExpiryReminders(mail);
    } catch {
      console.error('Plan expiry reminder failed.');
    }
  };
  void remindPlans();
  setInterval(() => void remindPlans(), 60 * 60 * 1000);

  const app = await NestFactory.create(AppModule);
  app.getHttpAdapter().getInstance().set('trust proxy', 1);
  app.useWebSocketAdapter(new IoAdapter(app));
  app.use((request: Request, response: Response, next: NextFunction) => {
    const origin = request.headers.origin;
    response.setHeader('Access-Control-Allow-Origin', origin || '*');
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS');
    response.setHeader(
      'Access-Control-Allow-Headers',
      request.headers['access-control-request-headers'] ||
      'Origin, X-Requested-With, Content-Type, Accept, Authorization, Cache-Control, Pragma',
    );
    response.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Type');
    response.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (request.method === 'OPTIONS') {
      response.status(204).end();
      return;
    }
    next();
  });
  app.enableCors({
    origin: (_origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => callback(null, true),
    credentials: true,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    exposedHeaders: ['Content-Disposition', 'Content-Type'],
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
  });
  app.use(cookieParser());
  app.use(express.urlencoded({ extended: true, limit: '6mb' }));
  app.use(express.json({ limit: '6mb' }));
  app.use((request: Request, response: Response, next: NextFunction) => {
    upload.fields([
      { name: 'photo', maxCount: 1 },
      { name: 'file', maxCount: 1 },
      { name: 'resume', maxCount: 1 },
      { name: 'documents', maxCount: 5 },
      { name: 'images', maxCount: 5 },
      { name: 'challengeFrames', maxCount: 3 },
    ])(request, response, (error) => {
      if (!error) return next();
      response.status(400).json({ message: error.message || 'Profile photo could not be read.', statusCode: 400 });
    });
  });
  app.setGlobalPrefix('api');

  const port = Number(process.env.PORT) || 4000;
  const host = process.env.HOST || '0.0.0.0';
  await app.listen(port, host);
  console.log(`Server running at http://localhost:${port}/api`);
  try {
    const routeCount = await syncPostmanCollection(app);
    console.log(`Postman collection updated with ${routeCount} routes`);
  } catch (error) {
    console.warn('Postman sync failed:', error instanceof Error ? error.message : String(error));
  }
}

void bootstrap();
