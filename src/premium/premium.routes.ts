import { PlanController, PublicPlanController } from './plan.controller.js';
import { PremiumController } from './premium.controller.js';
import { PremiumService } from './premium.service.js';

export const premiumControllers = [PublicPlanController, PlanController, PremiumController];
export const premiumProviders = [PremiumService];
