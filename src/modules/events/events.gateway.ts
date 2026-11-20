import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { isNotificationRecipient } from '../notifications/notifications.service.js';
import { ChatService, isChatAdminRole } from './chat.service.js';

@WebSocketGateway({
  cors: {
    origin: '*',
  },
  maxHttpBufferSize: 3_000_000,
})
export class EventsGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger('EventsGateway');

  constructor(private readonly chatService: ChatService) {}

  afterInit(server: Server) {
    this.logger.log('Enterprise WebSocket Gateway Initialized on port 4000');
  }

  handleConnection(client: Socket) {
    this.logger.log(`Client connected to real-time events: ${client.id}`);
    client.on('register', (data) => this.handleRegister(client, data));
    client.on('authenticate', (data) => this.handleRegister(client, data));
    client.on('chat_send_message', (data) => this.handleChatSendMessage(client, data));
    client.on('chat_edit_message', (data) => this.handleChatEditMessage(client, data));
    client.on('chat_delete_message', (data) => this.handleChatDeleteMessage(client, data));
    client.on('chat_typing', (data) => this.handleChatTyping(client, data));
    client.on('chat_read', (data) => this.handleChatRead(client, data));
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  @SubscribeMessage('ping')
  handlePing(client: Socket, data: any) {
    return { event: 'pong', data: { timestamp: new Date().toISOString() } };
  }

  private isCompanyChatAdmin(client: Socket): boolean {
    return client.data?.isSuperAdmin === true || isChatAdminRole(client.data?.role);
  }

  handleRegister(client: Socket, data: any) {
    if (data) {
      client.data.userId = data.userId || data.id;
      client.data.employeeId = data.employeeId;
      client.data.companyId = data.companyId;
      client.data.companyCode = data.companyCode;
      client.data.role = data.role;
      client.data.isSuperAdmin = data.role === 'SUPER_ADMIN' || data.isSuperAdmin === true;
    }
    return { status: 'registered' };
  }

  handleAuthenticate(client: Socket, data: any) {
    return this.handleRegister(client, data);
  }

  /**
   * Helper to selectively emit real-time events only to sockets whose registered user
   * passes the exact same HRMS recipient filtering rules.
   */
  public emitToAuthorizedSockets(
    eventName: string,
    payload: any,
    target: {
      module?: string;
      type?: string;
      companyId?: string | null;
      companyCode?: string | null;
      userId?: string | null;
    },
  ) {
    if (!this.server) return;
    const sockets = this.server.sockets?.sockets;
    if (!sockets || sockets.size === 0) return;

    for (const [_, client] of sockets) {
      const clientData = client.data || {};
      const clientUser = {
        id: clientData.userId,
        userId: clientData.userId,
        employeeId: clientData.employeeId,
        role: clientData.role,
        isSuperAdmin: clientData.role === 'SUPER_ADMIN' || clientData.isSuperAdmin === true,
        companyId: clientData.companyId,
        companyCode: clientData.companyCode,
      };

      // Disallow unregistered or unauthenticated sockets from receiving company events
      if (!clientUser.id && !clientUser.companyId && !clientUser.role) {
        continue;
      }

      if (!isNotificationRecipient(target, clientUser)) {
        continue;
      }

      client.emit(eventName, payload);
    }
  }

  /**
   * Broadcast an instant notification event to authorized recipients only
   */
  emitNotification(payload: {
    title: string;
    message: string;
    type: 'info' | 'success' | 'warning' | 'error';
    module: string;
    companyId?: string | null;
    companyCode?: string | null;
    userId?: string | null;
    timestamp?: string;
  }) {
    if (this.server) {
      const fullPayload = {
        ...payload,
        timestamp: payload.timestamp || new Date().toISOString(),
      };

      this.emitToAuthorizedSockets('notification', fullPayload, {
        module: payload.module,
        companyId: payload.companyId,
        companyCode: payload.companyCode,
        userId: payload.userId,
      });

      this.logger.log(`Broadcasted real-time notification: [${payload.module}] ${payload.title}`);
    }
  }

  /**
   * Broadcast an event when attendance is punched
   */
  emitAttendancePunch(data: any) {
    if (this.server) {
      const target = {
        module: 'attendance',
        companyId: data.companyId,
        companyCode: data.companyCode,
        userId: data.employeeId,
      };

      this.emitToAuthorizedSockets('attendance_punched', data, target);

      this.emitNotification({
        title: 'Attendance Recorded',
        message: `${data.employeeName || 'An employee'} checked in at ${data.time || 'now'}.`,
        type: 'info',
        module: 'attendance',
        companyId: data.companyId,
        companyCode: data.companyCode,
        userId: data.employeeId,
      });
    }
  }

  hasClients(): boolean {
    return Boolean(this.server && this.server.sockets?.sockets?.size);
  }

  /** One server clock for the employee and every admin watching that company. */
  emitShiftClocks(
    clocks: Array<{
      employeeId?: string;
      userId?: string;
      companyId?: string | null;
      companyCode?: string | null;
    }>,
    serverTime: string,
  ) {
    if (!this.server || clocks.length === 0) return;
    for (const [, client] of this.server.sockets.sockets) {
      const role = String(client.data?.role || '').toUpperCase();
      const clientCompanyId = client.data?.companyId || null;
      const clientCompanyCode = client.data?.companyCode || null;
      const isSuper = role === 'SUPER_ADMIN' || client.data?.isSuperAdmin === true;
      const isOperator =
        isSuper ||
        role === 'ADMIN' ||
        role === 'HR' ||
        role === 'HR_ADMIN' ||
        role === 'COMPANY_ADMIN' ||
        role === 'ORG_ADMIN';
      const visible = clocks.filter((clock) => {
        const isSelf =
          (clock.employeeId &&
            (client.data?.userId === clock.employeeId ||
              client.data?.employeeId === clock.employeeId)) ||
          (clock.userId &&
            (client.data?.userId === clock.userId || client.data?.employeeId === clock.userId));
        const sameCompany =
          (clock.companyId && clientCompanyId === clock.companyId) ||
          (clock.companyCode && clientCompanyCode === clock.companyCode);
        return isSelf || isSuper || (isOperator && sameCompany);
      });
      if (visible.length > 0) {
        client.emit('attendance_clock', { serverTime, clocks: visible });
      }
    }
  }

  emitAttendanceUpdate(data: any) {
    if (!this.server) return;
    const targetCompanyId = data?.companyId || null;
    const targetCompanyCode = data?.companyCode || null;
    const targetUserId = data?.employeeId || data?.userId || null;

    for (const [, client] of this.server.sockets.sockets) {
      const role = String(client.data?.role || '').toUpperCase();
      const clientCompanyId = client.data?.companyId || null;
      const clientCompanyCode = client.data?.companyCode || null;
      const sameCompany =
        (!targetCompanyId && !targetCompanyCode) ||
        (targetCompanyId && clientCompanyId === targetCompanyId) ||
        (targetCompanyCode && clientCompanyCode === targetCompanyCode);
      const isOperator =
        role === 'SUPER_ADMIN' ||
        role === 'ADMIN' ||
        role === 'HR' ||
        role === 'HR_ADMIN' ||
        role === 'COMPANY_ADMIN' ||
        role === 'ORG_ADMIN' ||
        client.data?.isSuperAdmin === true;
      const isSelf =
        Boolean(targetUserId) &&
        (client.data?.userId === targetUserId || client.data?.employeeId === targetUserId);

      if ((isOperator || isSelf) && (sameCompany || role === 'SUPER_ADMIN' || client.data?.isSuperAdmin === true)) {
        client.emit('attendance_updated', data);
      }
    }
  }

  private emitChatEvent(eventName: string, payload: any, sender: Socket) {
    if (!this.server) return;
    const senderCompanyId = sender.data?.companyId;
    const senderCompanyCode = sender.data?.companyCode;
    const isBroadcast = payload.recipientId === 'all' || payload.conversationId === 'conv-general';

    for (const [, client] of this.server.sockets.sockets) {
      const clientCompanyId = client.data?.companyId;
      const clientCompanyCode = client.data?.companyCode;
      const sameCompany =
        (!senderCompanyId && !senderCompanyCode) ||
        (!clientCompanyId && !clientCompanyCode) ||
        (senderCompanyId && clientCompanyId === senderCompanyId) ||
        (senderCompanyCode && clientCompanyCode === senderCompanyCode) ||
        (senderCompanyId && clientCompanyCode === senderCompanyId) ||
        (senderCompanyCode && clientCompanyId === senderCompanyCode);
      const clientIds = [
        client.data?.userId,
        client.data?.employeeId,
        this.isCompanyChatAdmin(client) ? 'company-admin' : null,
      ].filter(Boolean);
      const isParticipant =
        isBroadcast ||
        this.isCompanyChatAdmin(client) ||
        clientIds.includes(payload.senderId) ||
        clientIds.includes(payload.recipientId);

      if (isParticipant && (sameCompany || !isBroadcast)) {
        client.emit(eventName, payload);
      }
    }
  }

  private emitChatNotification(payload: any, sender: Socket) {
    if (!this.server) return;
    const isBroadcast = payload.recipientId === 'all' || payload.conversationId === 'conv-general';

    for (const [, client] of this.server.sockets.sockets) {
      if (client.id === sender.id) continue;
      const clientIds = [client.data?.userId, client.data?.employeeId].filter(Boolean);
      const isRecipient =
        isBroadcast ||
        (this.isCompanyChatAdmin(client) && payload.recipientId === 'company-admin') ||
        clientIds.includes(payload.recipientId);
      if (isRecipient) client.emit('chat_notification', payload);
    }
  }

  publishChatMessage(message: any) {
    if (!this.server || !message?.conversationId) return;
    const sender = {
      id: '',
      data: {
        companyId: message.companyId,
        companyCode: message.companyCode,
        userId: message.senderId,
        role: 'ADMIN',
      },
    } as Socket;
    this.emitChatEvent('chat_message_received', message, sender);
    this.emitChatNotification(
      {
        conversationId: message.conversationId,
        recipientId: message.recipientId,
        senderId: message.senderId,
        senderName: message.senderName,
        content: message.content,
      },
      sender,
    );
  }

  handleChatSendMessage(client: Socket, data: any) {
    if (!data?.conversationId || !data?.recipientId) return { status: 'error' };
    const registeredSenderId = this.isCompanyChatAdmin(client)
      ? 'company-admin'
      : client.data?.employeeId || client.data?.userId;
    if (!registeredSenderId) return { status: 'unauthorized' };

    const message = {
      ...data,
      id: data.id || `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      senderId: registeredSenderId,
      content: String(data.content || '').slice(0, 5000),
      timestamp: data.timestamp || new Date().toISOString(),
      status: 'delivered',
    };
    this.emitChatEvent('chat_message_received', message, client);
    void this.chatService.saveMessage({
      ...message,
      companyId: client.data?.companyId || null,
      companyCode: client.data?.companyCode || null,
      senderRole: registeredSenderId === 'company-admin' ? 'admin' : message.senderRole || 'employee',
    });
    this.emitChatNotification(
      {
        conversationId: message.conversationId,
        recipientId: message.recipientId,
        senderId: message.senderId,
        senderName: message.senderName,
        content: message.content,
      },
      client,
    );
    return { status: 'sent', messageId: message.id };
  }

  handleChatEditMessage(client: Socket, data: any) {
    if (!data?.conversationId || !data?.messageId) return { status: 'error' };
    const payload = {
      ...data,
      content: String(data.content || '').slice(0, 5000),
      isEdited: true,
      editedAt: new Date().toISOString(),
    };
    this.emitChatEvent('chat_message_edited', payload, client);
    void this.chatService.editMessage(payload.messageId, payload.content, payload.editedAt);
    return { status: 'edited' };
  }

  handleChatDeleteMessage(client: Socket, data: any) {
    if (!data?.conversationId || !data?.messageId) return { status: 'error' };
    this.emitChatEvent('chat_message_deleted', data, client);
    void this.chatService.deleteMessage(data.messageId);
    return { status: 'deleted' };
  }

  handleChatTyping(client: Socket, data: any) {
    if (!data?.conversationId) return;
    const userId = this.isCompanyChatAdmin(client)
      ? 'company-admin'
      : client.data?.employeeId || client.data?.userId;
    this.emitChatEvent('chat_typing_update', { ...data, userId }, client);
  }

  handleChatRead(client: Socket, data: any) {
    if (!data?.conversationId) return;
    const readerId = this.isCompanyChatAdmin(client)
      ? 'company-admin'
      : client.data?.employeeId || client.data?.userId || data.readerId;
    if (!readerId) return;
    void this.chatService.markConversationRead(data.conversationId, readerId);
    this.emitChatEvent(
      'chat_messages_read',
      {
        conversationId: data.conversationId,
        readerId,
        recipientId: data.recipientId || 'all',
        senderId: readerId,
        readAt: new Date().toISOString(),
      },
      client,
    );
  }

  /**
   * Broadcast leave status update
   */
  private emitToCompanyOperators(eventName: string, data: any) {
    if (!this.server) return;
    const targetCompanyId = data?.companyId || null;
    const targetCompanyCode = data?.companyCode || null;
    const targetUserId = data?.userId || data?.employeeId || null;

    for (const [, client] of this.server.sockets.sockets) {
      const role = String(client.data?.role || '').toUpperCase();
      const isOperator =
        role === 'SUPER_ADMIN' ||
        role === 'ADMIN' ||
        role === 'HR' ||
        role === 'HR_ADMIN' ||
        role === 'COMPANY_ADMIN' ||
        role === 'ORG_ADMIN' ||
        client.data?.isSuperAdmin === true;
      const clientCompanyId = client.data?.companyId || null;
      const clientCompanyCode = client.data?.companyCode || null;
      const sameCompany =
        (!targetCompanyId && !targetCompanyCode) ||
        (targetCompanyId && clientCompanyId === targetCompanyId) ||
        (targetCompanyCode && clientCompanyCode === targetCompanyCode);
      const isSelf =
        Boolean(targetUserId) &&
        (client.data?.userId === targetUserId || client.data?.employeeId === targetUserId);

      if ((isOperator && (sameCompany || role === 'SUPER_ADMIN' || client.data?.isSuperAdmin === true)) || isSelf) {
        client.emit(eventName, data);
      }
    }
  }

  emitLeaveRequest(data: any) {
    this.emitToCompanyOperators('leave_applied', data);
  }

  emitLeaveUpdate(data: any) {
    if (this.server) {
      this.emitToCompanyOperators('leave_updated', data);

      this.emitNotification({
        title: `Leave ${data.status}`,
        message: `Leave application for ${data.employeeName || 'employee'} was ${data.status.toLowerCase()}.`,
        type: data.status === 'Approved' ? 'success' : 'warning',
        module: 'leave',
        companyId: data.companyId,
        companyCode: data.companyCode,
        userId: data.userId,
      });
    }
  }

  /**
   * Broadcast announcement
   */
  emitAnnouncement(data: any) {
    if (this.server) {
      const target = {
        module: 'announcement',
        companyId: data.companyId,
        companyCode: data.companyCode,
      };

      this.emitToAuthorizedSockets('new_announcement', data, target);

      this.emitNotification({
        title: `New Announcement: ${data.title}`,
        message: data.content || 'A new company-wide announcement was published.',
        type: 'info',
        module: 'announcement',
        companyId: data.companyId,
        companyCode: data.companyCode,
      });
    }
  }
}
