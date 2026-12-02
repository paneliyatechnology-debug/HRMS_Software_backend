import { EmployeesDirectoryController, UserController } from './user.controller.js';
import { UserService } from './user.service.js';

export const userControllers = [UserController, EmployeesDirectoryController];
export const userProviders = [UserService];
