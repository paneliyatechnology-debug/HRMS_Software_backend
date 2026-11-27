import { DepartmentController } from './department.controller.js';
import { ManagerService } from './manager.service.js';
import { TaskController } from './task.controller.js';
import { TeamController } from './team.controller.js';

export const managerControllers = [DepartmentController, TeamController, TaskController];
export const managerProviders = [ManagerService];
