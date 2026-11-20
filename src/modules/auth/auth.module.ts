import { Module } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { AuthController } from './auth.controller.js';
import { SuperAdminModule } from '../super-admin/super-admin.module.js';
import { MailService } from '../../common/services/mail.service.js';

@Module({
  imports: [SuperAdminModule],
  controllers: [AuthController],
  providers: [AuthService, MailService],
  exports: [AuthService],
})
export class AuthModule {}
