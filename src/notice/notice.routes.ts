import { FcmService } from '../service/fcm.service.js';
import { NoticeController } from './notice.controller.js';
import { NoticeService } from './notice.service.js';

export const noticeControllers = [NoticeController];
export const noticeProviders = [NoticeService, FcmService];
