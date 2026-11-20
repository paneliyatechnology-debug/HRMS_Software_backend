import { Module, Global } from '@nestjs/common';
import { EventsGateway } from './events.gateway.js';
import { ChatService } from './chat.service.js';
import { ChatController } from './chat.controller.js';

@Global()
@Module({
  controllers: [ChatController],
  providers: [EventsGateway, ChatService],
  exports: [EventsGateway, ChatService],
})
export class EventsModule {}
