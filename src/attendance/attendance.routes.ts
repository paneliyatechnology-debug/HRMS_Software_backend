import { AttendanceController } from './attendance.controller.js';
import { AttendanceService } from './attendance.service.js';
import { FaceServiceClient } from './face-service.client.js';

export const attendanceControllers = [AttendanceController];
export const attendanceProviders = [AttendanceService, FaceServiceClient];
