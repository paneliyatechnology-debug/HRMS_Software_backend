import { ForbiddenException } from '@nestjs/common';
import { OnModuleDestroy } from '@nestjs/common';
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { bindAttendanceLive, publishAttendance } from '../attendance/attendance.live.js';
import { indiaToday } from '../attendance/attendance.logic.js';
import { AttendanceService } from '../attendance/attendance.service.js';
import {
  claimScanNonce,
  matchBestEmployee,
  verifyKioskSessionToken,
  withEmployeePunchLock,
} from '../attendance/face-kiosk.helper.js';
import { PremiumService } from '../premium/premium.service.js';
import type { UserRecord } from '../user/user.model.js';
import { UserService } from '../user/user.service.js';
import { ACCESS_COOKIE, readAccessToken } from '../user/user.token.js';
import { NoticeService } from '../notice/notice.service.js';
import { FcmService } from '../service/fcm.service.js';
import { AiService } from '../ai-assistant/ai.service.js';
import { ChatService } from './chat.service.js';

@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class TeamChatGateway implements OnGatewayConnection, OnGatewayInit, OnModuleDestroy {
  @WebSocketServer()
  server!: Server;

  private clockTimer?: NodeJS.Timeout;
  private faceCache = new Map<string, { at: number; profiles: Awaited<ReturnType<UserService['companyFaceProfiles']>> }>();

  constructor(
    private readonly chat: ChatService,
    private readonly users: UserService,
    private readonly premium: PremiumService,
    private readonly notices: NoticeService,
    private readonly attendance: AttendanceService,
    private readonly fcm: FcmService,
    private readonly ai: AiService,
  ) {}

  afterInit() {
    bindAttendanceLive({
      push: (companyId, userId, payload) => {
        this.server?.to(directRoom(companyId, userId)).emit('attendance_live', payload);
        this.server?.to(`attendance-office:${companyId}`).emit('attendance_live', payload);
      },
    });
    this.clockTimer = setInterval(() => {
      this.server?.emit('attendance_tick', { serverNow: new Date().toISOString() });
    }, 1000);
  }

  onModuleDestroy() {
    if (this.clockTimer) clearInterval(this.clockTimer);
  }

  pushCompanyData(companyId: string, scope: string) {
    if (!companyId || !scope) return;
    this.server?.to(`company:${companyId}`).emit('company_data', {
      companyId,
      scope,
      at: new Date().toISOString(),
    });
  }

  push(chat: { teamId: string }) {
    this.server?.to(room(chat.teamId)).emit('team_chat_message', chat);
  }

  pushStaff(chat: { companyId?: string; employeeId: string }) {
    const body = chat;
    if (chat.companyId) {
      this.server?.to(`staff:${chat.companyId}:${chat.employeeId}`).emit('staff_chat_message', body);
      this.server?.to(`staff-office:${chat.companyId}`).emit('staff_chat_message', body);
      return;
    }
    this.server?.emit('staff_chat_message', body);
  }

  pushStaffRead(read: { companyId?: string | null; employeeId: string; readerId: string; readAt: string }) {
    if (!read.companyId) return;
    this.server?.to(`staff:${read.companyId}:${read.employeeId}`).emit('staff_chat_read', read);
    this.server?.to(`staff-office:${read.companyId}`).emit('staff_chat_read', read);
  }

  pushNotice(input: {
    companyId?: string;
    userIds?: string[];
    rooms?: string[];
    id?: string;
    kind: 'message' | 'leave' | 'task';
    title: string;
    message: string;
    module: string;
  }) {
    if (!input.companyId) return;
    const notice = {
      id: input.id || crypto.randomUUID(),
      kind: input.kind,
      title: input.title,
      message: input.message,
      module: input.module,
      createdAt: new Date().toISOString(),
    };
    void this.storeNotice(input.companyId, input.userIds || [], input.rooms || [], notice).finally(() => {
      const sent = new Set<string>();
      for (const roomName of input.rooms || []) {
        if (sent.has(roomName)) continue;
        sent.add(roomName);
        this.server?.to(roomName).emit('app_notification', notice);
      }
      for (const userId of input.userIds || []) {
        const roomName = directRoom(input.companyId!, userId);
        if (sent.has(roomName)) continue;
        sent.add(roomName);
        this.server?.to(roomName).emit('app_notification', notice);
      }
    });
  }

  pushDirect(chat: { id?: string; companyId?: string; senderId: string; recipientId: string; userName?: string; text?: string }) {
    if (!chat.companyId) return;
    this.server?.to(directRoom(chat.companyId, chat.senderId)).emit('direct_chat_message', chat);
    this.server?.to(directRoom(chat.companyId, chat.recipientId)).emit('direct_chat_message', chat);
    this.pushNotice({
      companyId: chat.companyId,
      userIds: [chat.recipientId],
      id: chat.id ? `msg-${chat.id}` : undefined,
      kind: 'message',
      title: `Message from ${chat.userName || 'Someone'}`,
      message: chat.text || 'New message',
      module: 'chat',
    });
  }

  pushGroupList(group: { companyId?: string; memberIds?: string[] }) {
    if (!group.companyId || !group.memberIds) return;
    for (const userId of group.memberIds) {
      this.server?.to(directRoom(group.companyId, userId)).emit('group_chat_list', { companyId: group.companyId });
    }
  }

  pushGroup(chat: { id?: string; companyId?: string; memberIds?: string[]; groupId: string; userId?: string; userName?: string; text?: string }) {
    if (!chat.companyId || !chat.memberIds) return;
    for (const userId of chat.memberIds) {
      this.server?.to(directRoom(chat.companyId, userId)).emit('group_chat_message', chat);
    }
    this.pushNotice({
      companyId: chat.companyId,
      userIds: chat.memberIds.filter((userId) => userId !== chat.userId),
      id: chat.id ? `msg-${chat.id}` : undefined,
      kind: 'message',
      title: `Group message from ${chat.userName || 'Someone'}`,
      message: chat.text || 'New message',
      module: 'chat',
    });
  }

  pushDirectRead(read: { companyId?: string; readerId: string; otherId: string }) {
    if (!read.companyId) return;
    this.server?.to(directRoom(read.companyId, read.readerId)).emit('direct_chat_read', read);
    this.server?.to(directRoom(read.companyId, read.otherId)).emit('direct_chat_read', read);
  }

  pushForceLogout(
    companyId: string | null | undefined,
    userId: string,
    reason = 'Your account has been marked inactive by an administrator.',
  ) {
    if (!companyId || !userId) return;
    this.server?.to(directRoom(companyId, userId)).emit('force_logout', { userId, reason });
  }

  async handleConnection(client: Socket) {
    const user = await this.userFrom(client);
    if (!user) {
      client.disconnect();
      return;
    }
    client.data.user = user;
    if (user.companyId) {
      void client.join(directRoom(user.companyId, user.id));
      void client.join(`company:${user.companyId}`);
    }
    void client.join(`staff:${user.companyId || 'none'}:${user.id}`);
    if (user.companyId && (user.role === 'ADMIN' || user.role === 'HR' || user.role === 'MANAGER' || user.role === 'SUPER_ADMIN')) {
      void client.join(`staff-office:${user.companyId}`);
    }
    if (user.companyId && ['ADMIN', 'HR', 'HR_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN', 'MANAGER', 'SUPERVISOR', 'SUPER_ADMIN'].includes(user.role)) {
      void client.join(`attendance-office:${user.companyId}`);
    }
    if (user.companyId && (user.role === 'ADMIN' || user.role === 'HR' || user.role === 'SUPER_ADMIN')) {
      void client.join(`notice-leave:${user.companyId}`);
    }
    if (user.companyId) {
      try {
        const view = await this.attendance.logicFor(user.companyId, user.id, indiaToday());
        client.emit('attendance_live', { ...view, serverNow: new Date().toISOString() });
      } catch {
        // The clock still works from the attendance API if today's row cannot be read.
      }
    }
    if (user.companyId && (user.role === 'ADMIN' || user.role === 'MANAGER' || user.role === 'SUPER_ADMIN')) {
      void client.join(`notice-task:${user.companyId}`);
    }
    const teamIds = await this.chat.teamIdsFor(user);
    for (const teamId of teamIds) void client.join(room(teamId));
  }

  @SubscribeMessage('team_chat_join')
  async join(@ConnectedSocket() client: Socket, @MessageBody() body: { teamId?: string }) {
    const user = this.user(client);
    const teamId = String(body?.teamId || '');
    await this.chat.assertTeam(user, teamId);
    void client.join(room(teamId));
    return { teamId };
  }

  @SubscribeMessage('call_offer')
  async handleCallOffer(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { callId?: string; toUserId?: string; callType?: 'audio' | 'video'; offer?: unknown },
  ) {
    const user = this.user(client);
    const toUserId = String(body?.toUserId || '').trim();
    if (!user.companyId || !toUserId || !body?.offer) return { ok: false, message: 'Invalid call request.' };
    const callId = String(body.callId || crypto.randomUUID());
    const callType = body.callType === 'audio' ? 'audio' : 'video';
    const fromName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'Staff Member';

    void this.fcm
      .sendToUsers([toUserId], {
        id: `call-${callId}`,
        title: callType === 'video' ? '📹 Incoming Video Call' : '📞 Incoming Voice Call',
        body: `${fromName} is calling you...`,
        module: 'chat',
        url: '/chat',
      })
      .catch(() => {});

    const targetRoom = directRoom(user.companyId, toUserId);
    const peers = (await this.server?.in(targetRoom).fetchSockets().catch(() => [])) || [];
    if (!peers.length) {
      return { ok: false, offline: true, message: 'User is offline — push notification sent.' };
    }
    this.server?.to(targetRoom).emit('call_offer', {
      callId,
      fromUserId: user.id,
      fromName,
      fromAvatarUrl: user.avatarUrl || '',
      callType,
      offer: body.offer,
    });
    return { ok: true, callId };
  }

  @SubscribeMessage('call_answer')
  handleCallAnswer(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { callId?: string; toUserId?: string; answer?: unknown },
  ) {
    const user = this.user(client);
    const toUserId = String(body?.toUserId || '').trim();
    if (!user.companyId || !toUserId || !body?.answer) return { ok: false };
    this.server?.to(directRoom(user.companyId, toUserId)).emit('call_answer', {
      callId: String(body.callId || ''),
      fromUserId: user.id,
      answer: body.answer,
    });
    return { ok: true };
  }

  @SubscribeMessage('call_ice')
  handleCallIce(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { callId?: string; toUserId?: string; candidate?: unknown },
  ) {
    const user = this.user(client);
    const toUserId = String(body?.toUserId || '').trim();
    if (!user.companyId || !toUserId || !body?.candidate) return { ok: false };
    this.server?.to(directRoom(user.companyId, toUserId)).emit('call_ice', {
      callId: String(body.callId || ''),
      fromUserId: user.id,
      candidate: body.candidate,
    });
    return { ok: true };
  }

  private readonly loggedCalls = new Set<string>();

  private rememberCallLog(callId: string) {
    if (!callId) return false;
    if (this.loggedCalls.has(callId)) return false;
    this.loggedCalls.add(callId);
    if (this.loggedCalls.size > 500) {
      const first = this.loggedCalls.values().next().value;
      if (first) this.loggedCalls.delete(first);
    }
    return true;
  }

  private async emitCallLog(actor: UserRecord, toUserId: string, callId: string, text: string) {
    if (!actor.companyId || !toUserId || !this.rememberCallLog(callId)) return;
    try {
      const chat = await this.chat.sendDirect(actor, toUserId, text);
      this.server?.to(directRoom(actor.companyId, actor.id)).emit('direct_chat_message', chat);
      this.server?.to(directRoom(actor.companyId, toUserId)).emit('direct_chat_message', chat);
    } catch {
      // ignore call log persistence error
    }
  }

  @SubscribeMessage('call_reject')
  async handleCallReject(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { callId?: string; toUserId?: string; callType?: 'audio' | 'video'; reason?: string },
  ) {
    const user = this.user(client);
    const toUserId = String(body?.toUserId || '').trim();
    if (!user.companyId || !toUserId) return { ok: false };
    const callId = String(body.callId || '');
    const reason = body?.reason ? String(body.reason) : 'Declined';
    this.server?.to(directRoom(user.companyId, toUserId)).emit('call_reject', {
      callId,
      fromUserId: user.id,
      reason,
    });
    if (reason !== 'Busy') {
      const label = body?.callType === 'audio' ? '📞 Voice Call Declined' : '📹 Video Call Declined';
      await this.emitCallLog(user, toUserId, callId, label);
    }
    return { ok: true };
  }

  @SubscribeMessage('call_end')
  async handleCallEnd(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { callId?: string; toUserId?: string; callType?: 'audio' | 'video'; durationSec?: number },
  ) {
    const user = this.user(client);
    const toUserId = String(body?.toUserId || '').trim();
    if (!user.companyId || !toUserId) return { ok: false };
    const callId = String(body.callId || '');
    this.server?.to(directRoom(user.companyId, toUserId)).emit('call_end', {
      callId,
      fromUserId: user.id,
    });
    const dur = Math.max(0, Math.floor(Number(body?.durationSec || 0)));
    const isAudio = body?.callType === 'audio';
    const text = dur > 0
      ? `${isAudio ? '📞 Voice Call' : '📹 Video Call'} · ${String(Math.floor(dur / 60)).padStart(2, '0')}:${String(dur % 60).padStart(2, '0')}`
      : `${isAudio ? '📞 Missed Voice Call' : '📹 Missed Video Call'}`;
    await this.emitCallLog(user, toUserId, callId, text);
    return { ok: true };
  }

  @SubscribeMessage('ai_chat')
  async handleAiChat(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { requestId?: string; conversationId?: string; message?: string },
  ) {
    const user = this.user(client);
    const requestId = String(body?.requestId || '');
    const roleUpper = String(user.role || '').toUpperCase();
    if (roleUpper !== 'SUPER_ADMIN') {
      if (!user.companyId) {
        client.emit('ai_error', { requestId, message: 'Your account is not linked to a company.' });
        return;
      }
      const blocked = await this.premium.featureBlockMessage(user.companyId, 'ai_assistant');
      if (blocked) {
        client.emit('ai_error', { requestId, message: blocked });
        return;
      }
    }

    try {
      const result = await this.ai.processChat(
        user,
        { conversationId: body?.conversationId, message: String(body?.message || '') },
        {
          onMeta: (meta) => client.emit('ai_meta', { requestId, ...meta }),
          onTool: (toolName) => client.emit('ai_tool', { requestId, toolName }),
          onToken: (token) => client.emit('ai_token', { requestId, token }),
          onAttachment: (att) => client.emit('ai_attachment', { requestId, attachment: att }),
        },
      );
      client.emit('ai_done', { requestId, ...result });
    } catch (err: any) {
      client.emit('ai_error', { requestId, message: err?.message || 'AI request failed.' });
    }
  }

  @SubscribeMessage('ai_cancel')
  handleAiCancel(@ConnectedSocket() client: Socket, @MessageBody() body: { conversationId?: string }) {
    const user = this.user(client);
    return this.ai.cancelGeneration(user, body?.conversationId);
  }

  @SubscribeMessage('team_chat_send')
  async send(@ConnectedSocket() client: Socket, @MessageBody() body: { teamId?: string; text?: string }) {
    const user = this.user(client);
    const chat = await this.chat.send(user, String(body?.teamId || ''), String(body?.text || ''));
    this.server.to(room(chat.teamId)).emit('team_chat_message', chat);
    return chat;
  }

  @SubscribeMessage('team_chat_typing')
  async typing(@ConnectedSocket() client: Socket, @MessageBody() body: { teamId?: string }) {
    const user = this.user(client);
    const teamId = String(body?.teamId || '');
    await this.chat.assertTeam(user, teamId);
    client.to(room(teamId)).emit('team_chat_typing', {
      teamId,
      userId: user.id,
      userName: `${user.firstName} ${user.lastName}`.trim(),
    });
    return { ok: true };
  }

  @SubscribeMessage('face_kiosk_clock')
  async faceKioskClock(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { faceDescriptor?: unknown; action?: string; scanNonce?: string; kioskSessionToken?: string },
  ) {
    try {
      const user = this.user(client);
      if (user.role !== 'ADMIN' || !user.companyId) {
        return { ok: false, error: 'Only an active Company Admin can run face kiosk.' };
      }
      const companyId = user.companyId;
      const blocked = await this.premium.featureBlockMessage(companyId, 'face_clock');
      if (blocked) return { ok: false, error: blocked };
      if (!verifyKioskSessionToken(body?.kioskSessionToken, companyId, user.id)) {
        return { ok: false, error: 'Kiosk session expired or invalid. Refresh the kiosk.' };
      }
      if (!claimScanNonce(body?.scanNonce)) {
        return { ok: false, error: 'Duplicate face scan ignored.' };
      }

      const rawFace = body?.faceDescriptor;
      if (!Array.isArray(rawFace) || rawFace.length < 64) {
        return { ok: false, error: 'Face data is required.' };
      }
      const liveFace = rawFace.map(Number);
      if (liveFace.some((n) => !Number.isFinite(n))) {
        return { ok: false, error: 'Invalid face data.' };
      }

      const cached = this.faceCache.get(companyId);
      const now = Date.now();
      const profiles = cached && now - cached.at < 15000
        ? cached.profiles
        : await this.users.companyFaceProfiles(companyId);
      if (!cached || now - cached.at >= 15000) {
        this.faceCache.set(companyId, { at: now, profiles });
      }

      const matched = matchBestEmployee(profiles, liveFace);
      const employee = {
        id: matched.id,
        firstName: matched.firstName,
        lastName: matched.lastName,
        avatarUrl: matched.avatarUrl,
        role: matched.role,
      };
      const requestedAction = String(body?.action || '').trim();
      const validActions = new Set(['clock-in', 'clock-out', 'break-in', 'break-out']);

      return await withEmployeePunchLock(companyId, employee.id, async () => {
        if (!requestedAction) {
          const view = await this.attendance.logicFor(companyId, employee.id, indiaToday());
          const next = view.logic.next;
          if (next === 'blocked') {
            return {
              ok: true,
              data: {
                matched: true,
                action: 'none' as const,
                message: view.logic.blockedReason || 'Clock is not allowed today.',
                employee,
              },
            };
          }
          if (next === 'check-out') {
            return {
              ok: true,
              data: {
                matched: true,
                action: 'choose' as const,
                state: 'working' as const,
                options: ['break-in', 'clock-out'] as const,
                message: 'Choose Break In or Check Out.',
                employee,
              },
            };
          }
          if (next === 'break-end') {
            return {
              ok: true,
              data: {
                matched: true,
                action: 'choose' as const,
                state: 'on_break' as const,
                options: ['break-out'] as const,
                message: 'Your break is active. End your break?',
                employee,
              },
            };
          }
        }

        if (requestedAction && !validActions.has(requestedAction)) {
          return { ok: false, error: 'Invalid face kiosk action.' };
        }

        const flag = (requestedAction || 'clock-in') as 'clock-in' | 'clock-out' | 'break-in' | 'break-out';
        const saved = await this.attendance.clock(employee.id, companyId, {
          flag,
          workMode: 'Office',
          note: 'Face kiosk',
          photoUrl: null,
        });
        publishAttendance(companyId, employee.id, saved);
        return {
          ok: true,
          data: {
            matched: true,
            employee,
            ...saved,
          },
        };
      });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Face clock failed.';
      return { ok: false, error: msg };
    }
  }

  private async storeNotice(companyId: string, userIds: string[], rooms: string[], notice: { id: string; kind: string; title: string; message: string; module: string; createdAt: string }) {
    try {
      const people = new Set(userIds);
      for (const roomName of rooms) {
        const ids = await this.notices.usersForRoom(companyId, roomName);
        ids.forEach((id) => people.add(id));
      }
      const recipientIds = [...people];
      await this.notices.save(companyId, recipientIds, notice);
      void this.fcm
        .sendToUsers(recipientIds, {
          id: notice.id,
          title: notice.title,
          body: notice.message,
          module: notice.module,
        })
        .catch(() => {});
    } catch {
      console.error('Notice save failed.');
    }
  }

  private user(client: Socket) {
    const user = client.data.user as UserRecord | undefined;
    if (!user) throw new ForbiddenException('Login required.');
    return user;
  }

  private async userFrom(client: Socket) {
    const token = handshakeToken(client);
    const access = readAccessToken(token);
    if (!access) return null;
    try {
      const user = await this.users.findOne(access.sub);
      if (user.status !== 'Active') return null;
      const blocked = user.companyId ? await this.premium.blockMessage(user.companyId) : null;
      if (blocked && user.role !== 'SUPER_ADMIN') return null;
      return user;
    } catch {
      return null;
    }
  }
}

function room(teamId: string) {
  return `team:${teamId}`;
}

function directRoom(companyId: string, userId: string) {
  return `direct-user:${companyId}:${userId}`;
}

function handshakeToken(client: Socket) {
  const auth = client.handshake.auth?.token;
  if (typeof auth === 'string' && auth) return auth;
  const header = client.handshake.headers.cookie || '';
  const part = header.split(';').map((item) => item.trim()).find((item) => item.startsWith(`${ACCESS_COOKIE}=`));
  return part ? decodeURIComponent(part.slice(ACCESS_COOKIE.length + 1)) : '';
}

function faceDistance(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}
