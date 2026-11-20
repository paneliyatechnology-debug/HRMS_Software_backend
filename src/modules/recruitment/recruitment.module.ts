import { Module } from '@nestjs/common';
import { RecruitmentService } from './recruitment.service.js';
import { RecruitmentController } from './recruitment.controller.js';
import { EmployeesModule } from '../employees/employees.module.js';

@Module({
  imports: [EmployeesModule],
  controllers: [RecruitmentController],
  providers: [RecruitmentService],
  exports: [RecruitmentService],
})
export class RecruitmentModule {}
