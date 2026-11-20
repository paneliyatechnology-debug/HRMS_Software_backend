import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { ChatService, chatActorId } from './chat.service.js';
import { CreateChatMessageDto } from './dto/create-chat-message.dto.js';
import { MarkChatReadDto } from './dto/mark-chat-read.dto.js';

@ApiTags('Chat')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('chat')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Get('messages')
  @ApiOperation({ summary: 'List chat messages visible to the signed-in user' })
  list(@Req() req: any) {
    return this.chatService.listForUser(req.user);
  }

  @Post('messages')
  @ApiOperation({ summary: 'Save a chat message for the signed-in user' })
  async create(@Body() body: CreateChatMessageDto, @Req() req: any) {
    const user = req.user;
    const senderId = chatActorId(user);
    const message = {
      id: body.id,
      companyId: user?.companyId || null,
      companyCode: user?.companyCode || null,
      conversationId: body.conversationId,
      senderId,
      senderName: body.senderName || `${user?.firstName || ''} ${user?.lastName || ''}`.trim(),
      senderRole: senderId === 'company-admin' ? 'admin' : 'employee',
      recipientId: body.recipientId,
      recipientName: body.recipientName || '',
      content: body.content || '',
      attachments: body.attachments,
      timestamp: body.timestamp || new Date().toISOString(),
      status: 'delivered',
    };
    await this.chatService.saveMessage(message);
    return message;
  }

  @Post('messages/read')
  @ApiOperation({ summary: 'Mark a conversation as read, like a WhatsApp blue double tick' })
  async markRead(@Body() body: MarkChatReadDto, @Req() req: any) {
    const readerId = chatActorId(req.user);
    await this.chatService.markConversationRead(body.conversationId, readerId);
    return { conversationId: body.conversationId, readerId, status: 'read' };
  }
}
