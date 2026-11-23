import { ApplicationController } from './application.controller.js';
import { OpeningController } from './opening.controller.js';
import { RecruitmentService } from './recruitment.service.js';

export const recruitmentControllers = [OpeningController, ApplicationController];
export const recruitmentProviders = [RecruitmentService];
