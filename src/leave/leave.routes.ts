import { LeaveTypeController } from './leave-type.controller.js';
import { LeaveController } from './leave.controller.js';
import { LeaveService } from './leave.service.js';

export const leaveControllers = [LeaveTypeController, LeaveController];
export const leaveProviders = [LeaveService];
