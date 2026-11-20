import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module.js';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import express from 'express';
import cookieParser from 'cookie-parser';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Enable CORS with credentials support for HttpOnly cookies and authorization
  const defaultAllowedOrigins = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:3001',
    'http://127.0.0.1:3001',
    'http://localhost:4000',
    'http://127.0.0.1:4000',
    'http://192.168.1.109:3000',
    'http://192.168.1.104:3000',
    'http://192.168.1.106:3000',
    'http://192.168.1.108:3000',
    "*"

  ];
  const envOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    : [];
  const allowedOrigins = new Set([...defaultAllowedOrigins, ...envOrigins]);

  app.enableCors({
    origin: (origin: any, callback: any) => {
      // Allow non-browser tools, same-origin, or CLI requests (where origin is undefined)
      if (
        !origin ||
        allowedOrigins.has(origin) ||
        allowedOrigins.has('*') ||
        /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/.test(origin)
      ) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  app.use(cookieParser());

  // Global validation pipe with automatic transformation
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // Global filters & interceptors
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new LoggingInterceptor());

  // Ensure uploads directories exist in active project paths
  const uploadRoots = [
    path.resolve(process.cwd(), 'uploads'),
    path.resolve(process.cwd(), 'HRMS_Software_Website', 'uploads'),
    path.resolve(process.cwd(), '..', 'uploads'),
  ];
  for (const root of uploadRoots) {
    const docsDir = path.join(root, 'documents');
    if (!fs.existsSync(docsDir)) {
      try { fs.mkdirSync(docsDir, { recursive: true }); } catch {}
    }
    const profDir = path.join(root, 'profiles');
    if (!fs.existsSync(profDir)) {
      try { fs.mkdirSync(profDir, { recursive: true }); } catch {}
    }
    if (fs.existsSync(root)) {
      app.use('/uploads', express.static(root));
      app.use('/api/uploads', express.static(root));
    }
  }

  // Redirect root '/' to Swagger Documentation
  app.getHttpAdapter().get('/', (_req: any, res: any) => {
    res.redirect('/api/docs');
  });

  // Automatically normalize redundant slashes and common URL typos/prefix duplications
  app.use((req: any, _res: any, next: any) => {
    if (req.url) {
      req.url = req.url.replace(/\/{2,}/g, '/');
      // Normalize duplicate /api/api/ (e.g. when {{baseUrl}} already includes /api)
      req.url = req.url.replace(/^\/api\/api\//i, '/api/');
      req.url = req.url.replace(/^\/as\/api\//i, '/api/');
      // Normalize case for action endpoints (/Reject -> /reject, /Approve -> /approve)
      req.url = req.url.replace(/\/Reject(\?|$)/i, '/reject$1');
      req.url = req.url.replace(/\/Approve(\?|$)/i, '/approve$1');
    }
    next();
  });

  // Global API Prefix
  app.setGlobalPrefix('api');

  // Swagger OpenAPI Documentation Setup
  const config = new DocumentBuilder()
    .setTitle('Paneliya Enterprise HRMS API')
    .setDescription(
      'Clean Architecture Modular REST API for Paneliya HRMS with full lifecycle coverage.\n\n' +
      '### Architecture Highlights:\n' +
      '- **Clean Architecture**: Folder-wise modular structure under `src/modules/`\n' +
      '- **Full Lifecycle Coverage**: Authentication, Employees, Organization, Attendance, Leaves, Payroll, Recruitment, Performance, Training, Assets, Resignations, Holidays, Documents, Announcements, Notifications, Audit Logs, Reports & Analytics, and Settings\n' +
      '- **Real-time WebSockets**: Socket.IO Gateway on port 4000\n' +
      '- **Type-Safe Validation**: Interactive DTO schemas with class-validator & Swagger decorators',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .addTag('System Health', 'API status and system vitality')
    .addTag('Authentication', 'JWT authentication, RBAC session switching, user accounts')
    .addTag('Payments', 'Razorpay order creation and payment verification')
    .addTag('Super Admin', 'Master Super Admin operations, full cross-module access, system health, user RBAC, and maintenance')
    .addTag('Employees', 'Employee profiles, 11-tab records, directory search')
    .addTag('Organization', 'Departments, designations, branch locations, visual org hierarchy')
    .addTag('Attendance', 'Punch clock, biometric reader sync, manual regularizations')
    .addTag('Leaves', 'Leave applications, quotas & balance calculation, multi-level approvals')
    .addTag('Payroll', 'Automated monthly payroll runs, salary slips, disbursement status')
    .addTag('Recruitment', 'Job requisitions, ATS applicant pipeline, interview scheduling, 1-click hire')
    .addTag('Performance', 'Appraisal review cycles, KPI scores, manager feedback & ratings')
    .addTag('Training', 'Corporate programs, employee course enrollment, certification tracking')
    .addTag('Assets', 'Hardware equipment registry, laptop assignment & returns')
    .addTag('Resignations', 'Exit management, notice periods, multi-department clearance workflow')
    .addTag('Holidays', 'Corporate and national public calendar holidays')
    .addTag('Documents', 'Employee dossier records, multipart file uploads, compliance verification')
    .addTag('Announcements', 'Company-wide notices and broadcast alerts')
    .addTag('Notifications', 'In-app real-time notification items and mark-as-read')
    .addTag('Audit Logs', 'Security and state-change audit trail logs')
    .addTag('Reports & Analytics', 'Executive dashboard metrics, charts, and CSV export')
    .addTag('Settings', 'Enterprise organization policies, shifts, and RBAC matrix')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document, {
    swaggerOptions: {
      persistAuthorization: true,
      displayRequestDuration: true,
      filter: true,
      docExpansion: 'none',
    },
  });

  function getNetworkIps(): string[] {
    const ips: string[] = [];
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name] || []) {
        if (iface.family === 'IPv4' && !iface.internal) {
          ips.push(iface.address);
        }
      }
    }
    return ips;
  }

  const port = Number(process.env.PORT) || 4000;
  const host = process.env.HOST || '0.0.0.0';
  await app.listen(port, host);

  const networkIps = getNetworkIps();
  console.log(`Enterprise HRMS Backend is active at:`);
  console.log(`  - Local:   http://localhost:${port}/api`);
  for (const ip of networkIps) {
    console.log(`  - Network: http://${ip}:${port}/api`);
  }
  console.log(`Swagger OpenAPI documentation:`);
  console.log(`  - Local:   http://localhost:${port}/api/docs`);
  for (const ip of networkIps) {
    console.log(`  - Network: http://${ip}:${port}/api/docs`);
  }
}
await bootstrap();
