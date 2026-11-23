import { TeamChatController } from './chat.controller.js';
import { DirectChatController } from './direct.controller.js';
import { GroupChatController } from './group.controller.js';
import { StaffChatController } from './staff.controller.js';
import { TeamChatGateway } from './chat.gateway.js';
import { ChatService } from './chat.service.js';

export const chatControllers = [GroupChatController, DirectChatController, StaffChatController, TeamChatController];
export const chatProviders = [ChatService, TeamChatGateway];
