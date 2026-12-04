import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { ACCESS_DENIED, assertAccess, hasPermission } from '../permission/permission.model.js';
import type { UserRecord, UserRole } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { UserService } from '../user/user.service.js';
import { CompanyService } from '../company/company.service.js';
import { PremiumService } from '../premium/premium.service.js';
import { ATTENDANCE_STATUSES, type AttendanceStatus, type PunchType, type WorkMode } from './attendance.model.js';
import { indiaToday, isRealDate } from './attendance.logic.js';
import { publishAttendance } from './attendance.live.js';
import { assertClockTime, AttendanceService, shiftMinutes } from './attendance.service.js';
import {
  claimScanNonce,
  issueKioskSessionToken,
  matchBestEmployee,
  verifyKioskSessionToken,
  withEmployeePunchLock,
} from './face-kiosk.helper.js';
import { CloudinaryService } from '../service/cloudinary.service.js';
import { FaceServiceClient } from './face-service.client.js';

@Controller('attendance')
@UseGuards(AccessTokenGuard)
export class AttendanceController {
  private readonly attemptedAvatarBackfill = new Set<string>();

  constructor(
    private readonly attendance: AttendanceService,
    private readonly users: UserService,
    private readonly companies: CompanyService,
    private readonly photos: CloudinaryService,
    private readonly premium: PremiumService,
    private readonly faceService: FaceServiceClient,
  ) { }

  @Post('face-analyze')
  async faceAnalyze(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertActive(actor);
    this.faceService.checkRateLimit(`analyze:${actor.id}`, 45, 10_000);
    const frame = extractFrameBuffer(request, body);
    if (!frame) throw new BadRequestException('Camera frame is required.');
    return this.faceService.analyzeFrame(frame, String(body?.checkLiveness ?? 'true') !== 'false');
  }

  @Post('face-verify')
  async faceVerify(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertActive(actor);
    const companyId = ownCompany(actor);
    const blocked = await this.premium.featureBlockMessage(companyId, 'face_selfie');
    if (blocked) throw new ForbiddenException(blocked);
    this.faceService.checkRateLimit(`verify:${actor.id}`, 15, 60_000);
    await this.assertFaceMatch(actor, body, request);
    return { match: true, message: 'Face verified.' };
  }

  @Get('kiosk-session')
  async kioskSession(@Req() request: Request) {
    const actor = actorOf(request);
    assertActive(actor);
    if (actor.role !== 'ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    const companyId = companyForManager(actor, '');
    const blocked = await this.premium.featureBlockMessage(companyId, 'face_clock');
    if (blocked) throw new ForbiddenException(blocked);
    return issueKioskSessionToken(companyId, actor.id);
  }

  @Post('face-kiosk')
  async faceKiosk(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertActive(actor);
    if (actor.role !== 'ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    const companyId = companyForManager(actor, String(body.companyId || ''));
    const blocked = await this.premium.featureBlockMessage(companyId, 'face_clock');
    if (blocked) throw new ForbiddenException(blocked);
    if (!verifyKioskSessionToken(body.kioskSessionToken, companyId, actor.id)) {
      throw new ForbiddenException('Kiosk session expired or invalid. Refresh the kiosk.');
    }
    this.faceService.checkRateLimit(`kiosk:${companyId}`, 40, 10_000);
    if (!claimScanNonce(body.scanNonce ? String(body.scanNonce) : null)) {
      throw new BadRequestException('Duplicate face scan ignored.');
    }

    const frame = extractFrameBuffer(request, body);
    let matched: { id: string; firstName: string; lastName: string; avatarUrl: string | null; role: string };

    if (frame) {
      await this.backfillFacesFromAvatars(companyId);
      const profiles = await this.users.companyEncryptedFaceProfiles(companyId);
      if (!profiles.length) {
        throw new BadRequestException('No employees have enrolled face biometrics yet. Please enroll faces first.');
      }
      const challengeFrames = extractChallengeBuffers(request, body);
      const cacheVersion = String(profiles.length);
      let verifyRes = await this.faceService.verify({
        image: frame,
        companyId,
        companyProfiles: [],
        challengeFrames,
        challengeType: body.challengeType ? String(body.challengeType) : undefined,
        cacheVersion,
      });
      if (verifyRes.code === 'CACHE_MISS') {
        verifyRes = await this.faceService.verify({
          image: frame,
          companyId,
          companyProfiles: profiles.map((p) => ({ employeeId: p.id, encryptedEmbeddings: p.encryptedEmbeddings })),
          challengeFrames,
          challengeType: body.challengeType ? String(body.challengeType) : undefined,
          cacheVersion,
        });
      }
      if (!verifyRes.matched || !verifyRes.employeeId) {
        if (verifyRes.code === 'CHALLENGE_REQUIRED') {
          return {
            matched: false,
            code: 'CHALLENGE_REQUIRED',
            message: verifyRes.message || 'Checking liveness.',
            livenessStatus: verifyRes.livenessStatus,
            livenessScore: verifyRes.livenessScore,
          };
        }
        throw new BadRequestException(verifyRes.message || 'Face not registered.');
      }
      const found = profiles.find((p) => p.id === verifyRes.employeeId);
      if (!found) throw new BadRequestException('Face not registered.');
      matched = found;
    } else if (process.env.ALLOW_LEGACY_FACE_DESCRIPTOR === 'true' && body.faceDescriptor) {
      const liveFace = readFaceVector(body.faceDescriptor);
      const profiles = await this.users.companyFaceProfiles(companyId);
      matched = matchBestEmployee(profiles, liveFace);
    } else {
      throw new BadRequestException('Live camera frame is required for Face Clock verification.');
    }
    const employee = {
      id: matched.id,
      firstName: matched.firstName,
      lastName: matched.lastName,
      avatarUrl: matched.avatarUrl,
      role: matched.role,
    };
    const requestedAction = String(body.action || body.flag || '').trim();
    const validActions = new Set(['clock-in', 'clock-out', 'break-in', 'break-out']);

    return withEmployeePunchLock(companyId, employee.id, async () => {
      const view = await this.attendance.activeLogicFor(companyId, employee.id);
      const next = view.logic.next;

      if (!requestedAction) {
        if (next === 'blocked') {
          return {
            matched: true,
            action: 'none' as const,
            message: view.logic.blockedReason || 'Clock is not allowed today.',
            employee,
          };
        }
        if (next === 'check-out') {
          return {
            matched: true,
            action: 'choose' as const,
            state: 'working' as const,
            options: ['break-in', 'clock-out'] as const,
            message: 'Choose Break In or Check Out.',
            employee,
          };
        }
      }

      if (requestedAction && !validActions.has(requestedAction)) {
        throw new BadRequestException('Invalid face kiosk action.');
      }

      const flag = (requestedAction || (next === 'break-end' ? 'break-out' : 'clock-in')) as
        | 'clock-in'
        | 'clock-out'
        | 'break-in'
        | 'break-out';
      const saved = await this.attendance.clock(employee.id, companyId, {
        flag,
        workMode: 'Office',
        note: 'Face kiosk',
        photoUrl: null,
      });
      publishAttendance(companyId, employee.id, saved);
      return {
        matched: true,
        employee,
        ...saved,
      };
    });
  }

  @Post('clock')
  async clock(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertCanClock(actor);
    assertActive(actor);
    const companyId = ownCompany(actor);
    const activeFeatures = await this.premium.companyFeatures(companyId);
    const hasFaceSelfie = activeFeatures.premium && activeFeatures.features.includes('face_selfie');
    const hasGeofence = activeFeatures.premium && activeFeatures.features.includes('geofence');
    const needsFace = (actor.role === 'EMPLOYEE' || actor.role === 'HR' || actor.role === 'MANAGER') && hasFaceSelfie;
    if (needsFace && !actor.avatarUrl) {
      throw new BadRequestException('Upload your profile photo before attendance.');
    }
    const flag = String(body.flag || '').trim();
    if (!flag) throw new BadRequestException('flag is required.');
    const workMode = readWorkMode(body.workMode, 'Office');
    if (flag === 'clock-in' || flag === 'clock-out') {
      await this.assertEmployeePunch(actor, companyId, body, workMode, needsFace, hasGeofence, request);
    }
    let photoUrl: string | null = null;
    if ((flag === 'clock-in' || flag === 'clock-out') && body.photo) {
      photoUrl = await this.photos.uploadDataImage(String(body.photo), 'hrms/attendance');
    }
    const saved = await this.attendance.clock(actor.id, companyId, {
      flag,
      workMode,
      note: readNote(body.note),
      photoUrl,
    });
    publishAttendance(companyId, actor.id, saved);
    return saved;
  }

  private async backfillFacesFromAvatars(companyId: string, employeeId?: string) {
    const candidates = await this.users.employeesNeedingAvatarFaceBackfill(companyId, employeeId);
    const pending = candidates.filter(
      (c) => /^https?:\/\//i.test(c.avatarUrl) && !this.attemptedAvatarBackfill.has(`${c.id}:${c.avatarUrl}`),
    );
    if (!pending.length) return;
    const existing = await this.users.companyEncryptedFaceProfiles(companyId);
    const existingProfiles = existing.map((e) => ({
      employeeId: e.id,
      encryptedEmbeddings: e.encryptedEmbeddings,
    }));
    for (const emp of pending) {
      this.attemptedAvatarBackfill.add(`${emp.id}:${emp.avatarUrl}`);
      try {
        const res = await fetch(emp.avatarUrl, { signal: AbortSignal.timeout(6000) });
        if (!res.ok) continue;
        const arr = await res.arrayBuffer();
        const buffer = Buffer.from(arr);
        if (!buffer.length) continue;
        const mimetype = res.headers.get('content-type') || 'image/jpeg';
        const enrolled = await this.faceService.enroll({
          images: [{ buffer, mimetype }],
          companyId,
          employeeId: emp.id,
          existingCompanyProfiles: existingProfiles,
          skipLiveness: true,
        });
        await this.users.saveEncryptedFaceEmbedding(
          emp.id,
          companyId,
          enrolled.encryptedEmbeddings,
          enrolled.embeddingVersion,
        );
        existingProfiles.push({ employeeId: emp.id, encryptedEmbeddings: enrolled.encryptedEmbeddings });
      } catch {
        // Skip avatars that cannot be enrolled automatically
      }
    }
  }

  private async assertFaceMatch(actor: UserRecord, body: Record<string, unknown>, request?: Request) {
    const frame = request ? extractFrameBuffer(request, body) : extractFrameBuffer(undefined, body);
    if (frame && actor.companyId) {
      await this.backfillFacesFromAvatars(actor.companyId, actor.id);
      const profiles = await this.users.companyEncryptedFaceProfiles(actor.companyId);
      const mine = profiles.filter((p) => p.id === actor.id);
      if (!mine.length) {
        throw new BadRequestException('Face not registered. Please complete face enrollment first.');
      }
      const challengeFrames = request ? extractChallengeBuffers(request, body) : [];
      const verifyRes = await this.faceService.verify({
        image: frame,
        companyId: actor.companyId,
        companyProfiles: mine.map((p) => ({ employeeId: p.id, encryptedEmbeddings: p.encryptedEmbeddings })),
        challengeFrames,
        challengeType: body.challengeType ? String(body.challengeType) : undefined,
        targetEmployeeId: actor.id,
      });
      if (!verifyRes.matched) {
        throw new BadRequestException(verifyRes.message || 'Face verification failed.');
      }
      return;
    }
    if (process.env.ALLOW_LEGACY_FACE_DESCRIPTOR === 'true' && body.faceDescriptor) {
      const savedFace = await this.users.faceDescriptor(actor.id);
      if (!savedFace) throw new BadRequestException('Upload your profile photo again so your face can be saved.');
      const liveFace = readFaceVector(body.faceDescriptor);
      const distance = faceDistance(savedFace, liveFace);
      if (liveFace.length !== savedFace.length || !Number.isFinite(distance) || distance > 0.38) {
        throw new BadRequestException('Face does not match your profile photo.');
      }
      return;
    }
    throw new BadRequestException('Live camera frame is required for face verification.');
  }

  private async assertEmployeePunch(
    actor: UserRecord,
    companyId: string,
    body: Record<string, unknown>,
    workMode: WorkMode,
    requireFaceMatch: boolean,
    requireGeofence: boolean,
    request?: Request,
  ) {
    if (requireFaceMatch) {
      await this.assertFaceMatch(actor, body, request);
    }
    if (!requireGeofence || actor.role !== 'EMPLOYEE' || workMode === 'Work From Home') return;
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    const fence = await this.companies.geofence(companyId);
    if (!fence.enabled) return;
    const officeLatitude = Number(fence.latitude);
    const officeLongitude = Number(fence.longitude);
    if (!Number.isFinite(officeLatitude) || !Number.isFinite(officeLongitude)) return;
    const distance = metersBetween(latitude, longitude, officeLatitude, officeLongitude);
    const accuracy = Math.min(Math.max(Number(body.accuracy) || 0, 0), fence.radiusMeters);
    if (distance > fence.radiusMeters + accuracy) {
      throw new BadRequestException(`You are ${distance} m from ${fence.officeName}. Punch is allowed only within ${fence.radiusMeters} m.`);
    }
  }

  @Get('logic')
  async logic(@Req() request: Request) {
    const actor = actorOf(request);
    const query = request.query as Record<string, string | undefined>;
    const explicitDate = readDate(pick(query, 'date'), 'date');
    const target = await this.resolveEmployee(actor, pick(query, 'employeeId', 'employee_id'), pick(query, 'companyId', 'company_id'), false);
    const view = explicitDate
      ? await this.attendance.logicFor(target.companyId, target.userId, explicitDate)
      : await this.attendance.activeLogicFor(target.companyId, target.userId);
    if (target.userId === actor.id && !canClock(actor)) return blockedClock(view);
    return view;
  }

  @Get('calendar')
  async calendar(@Req() request: Request) {
    const actor = actorOf(request);
    const query = request.query as Record<string, string | undefined>;
    const period = readPeriod(request);
    const employeeId = pick(query, 'employeeId', 'employee_id');
    if (!canManageAttendance(actor)) {
      assertOwnAttendance(actor);
      if (employeeId && employeeId !== actor.id) throw new ForbiddenException(ACCESS_DENIED);
      return this.attendance.calendar({ companyId: ownCompany(actor), userId: actor.id, ...period });
    }
    const companyId = companyForManager(actor, pick(query, 'companyId', 'company_id'));
    await this.companyOrFail(companyId);
    if (employeeId) await this.visiblePerson(actor, employeeId, companyId);
    return this.attendance.calendar({
      companyId,
      userId: employeeId || undefined,
      roles: employeeId ? undefined : visibleRoles(actor),
      ...period,
    });
  }

  @Get('summary')
  async summary(@Req() request: Request) {
    const actor = actorOf(request);
    const query = request.query as Record<string, string | undefined>;
    const period = readPeriod(request);
    const employeeId = pick(query, 'employeeId', 'employee_id');
    if (!canManageAttendance(actor)) {
      assertOwnAttendance(actor);
      if (employeeId && employeeId !== actor.id) throw new ForbiddenException(ACCESS_DENIED);
      return this.attendance.summary({ companyId: ownCompany(actor), userId: actor.id, ...period });
    }
    const companyId = companyForManager(actor, pick(query, 'companyId', 'company_id'));
    await this.companyOrFail(companyId);
    if (employeeId) await this.visiblePerson(actor, employeeId, companyId);
    return this.attendance.summary({
      companyId,
      userId: employeeId || undefined,
      roles: employeeId ? undefined : visibleRoles(actor),
      ...period,
    });
  }

  @Get('settings')
  settings(@Req() request: Request) {
    const actor = actorOf(request);
    if (!canManageAttendance(actor)) assertOwnAttendance(actor);
    const companyId = canManageAttendance(actor)
      ? companyForManager(actor, pick(request.query as Record<string, string | undefined>, 'companyId', 'company_id'))
      : ownCompany(actor);
    return this.attendance.getSettings(companyId);
  }

  @Put('settings')
  async saveSettings(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertManager(actor);
    const companyId = companyForManager(actor, String(body.companyId || ''));
    await this.companyOrFail(companyId);
    const shiftStart = assertClockTime(String(body.shiftStart || ''));
    const shiftEnd = assertClockTime(String(body.shiftEnd || ''));
    if (shiftMinutes(shiftStart, shiftEnd) <= 0) throw new BadRequestException('shiftEnd must be after shiftStart.');
    const graceMinutes = Number(body.graceMinutes);
    if (!Number.isInteger(graceMinutes) || graceMinutes < 0 || graceMinutes > 120) {
      throw new BadRequestException('graceMinutes must be a whole number from 0 to 120.');
    }
    const weeklyOffs = String(body.weeklyOffs ?? '0')
      .split(',')
      .map((day) => Number(day.trim()))
      .filter((day, index, all) => Number.isInteger(day) && day >= 0 && day <= 6 && all.indexOf(day) === index);
    if (!weeklyOffs.length) throw new BadRequestException('weeklyOffs must list weekday numbers from 0 (Sunday) to 6 (Saturday).');
    const settings = await this.attendance.saveSettings(companyId, { shiftStart, shiftEnd, graceMinutes, weeklyOffs });
    return { message: 'Attendance settings saved.', settings };
  }

  @Get('kiosk-voice')
  async kioskVoice(@Req() request: Request) {
    const actor = actorOf(request);
    assertActive(actor);
    const companyId = canManageAttendance(actor)
      ? companyForManager(actor, pick(request.query as Record<string, string | undefined>, 'companyId', 'company_id'))
      : ownCompany(actor);
    const settings = await this.attendance.getSettings(companyId);
    return {
      kioskVoiceLang: settings.kioskVoiceLang || 'en-IN',
      kioskVoiceGender: settings.kioskVoiceGender || 'female',
    };
  }

  @Put('kiosk-voice')
  async saveKioskVoice(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertActive(actor);
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException(ACCESS_DENIED);
    const companyId = companyForManager(actor, String(body.companyId || ''));
    await this.companyOrFail(companyId);
    const allowedLangs = new Set(['en-IN', 'hi-IN', 'gu-IN', 'fr-FR', 'zh-CN', 'es-ES']);
    const kioskVoiceLang = String(body.kioskVoiceLang || 'en-IN').trim();
    if (!allowedLangs.has(kioskVoiceLang)) {
      throw new BadRequestException('Invalid voice language.');
    }
    const kioskVoiceGender = String(body.kioskVoiceGender || 'female').trim().toLowerCase() === 'male' ? 'male' : 'female';
    const voice = await this.attendance.saveKioskVoice(companyId, { kioskVoiceLang, kioskVoiceGender });
    return { message: 'Face clock voice settings saved.', ...voice };
  }

  private static readonly ttsCache = new Map<string, Buffer>();

  @Post('kiosk-tts')
  async kioskTts(@Body() body: Record<string, unknown>, @Req() request: Request, @Res() response: Response) {
    assertActive(actorOf(request));
    const text = String(body.text || '').trim().slice(0, 300);
    if (!text) throw new BadRequestException('text is required.');
    const lang = String(body.lang || 'en-IN').trim();
    const gender = String(body.gender || 'female').trim().toLowerCase() === 'male' ? 'male' : 'female';

    const voiceMap: Record<string, { female: string; male: string }> = {
      'en-IN': { female: 'en-IN-NeerjaNeural', male: 'en-IN-PrabhatNeural' },
      'hi-IN': { female: 'hi-IN-SwaraNeural', male: 'hi-IN-MadhurNeural' },
      'gu-IN': { female: 'gu-IN-DhwaniNeural', male: 'gu-IN-NiranjanNeural' },
      'fr-FR': { female: 'fr-FR-DeniseNeural', male: 'fr-FR-HenriNeural' },
      'zh-CN': { female: 'zh-CN-XiaoxiaoNeural', male: 'zh-CN-YunxiNeural' },
      'es-ES': { female: 'es-ES-ElviraNeural', male: 'es-ES-AlvaroNeural' },
    };
    const voiceName = (voiceMap[lang] || voiceMap['en-IN'])[gender];
    const cacheKey = `${voiceName}:${text}`;

    let audio = AttendanceController.ttsCache.get(cacheKey);
    if (!audio) {
      const tts = new MsEdgeTTS();
      try {
        await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        const { audioStream } = tts.toStream(text);
        const chunks: Buffer[] = [];
        for await (const chunk of audioStream) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        audio = Buffer.concat(chunks);
        if (AttendanceController.ttsCache.size >= 100) {
          const oldestKey = AttendanceController.ttsCache.keys().next().value;
          if (oldestKey) AttendanceController.ttsCache.delete(oldestKey);
        }
        AttendanceController.ttsCache.set(cacheKey, audio);
      } finally {
        tts.close();
      }
    }

    response.setHeader('Content-Type', 'audio/mpeg');
    response.setHeader('Cache-Control', 'private, max-age=86400');
    response.send(audio);
  }

  @Get('weekend-rules')
  weekendRules(@Req() request: Request) {
    const actor = actorOf(request);
    if (!canManageAttendance(actor)) assertOwnAttendance(actor);
    const companyId = canManageAttendance(actor)
      ? companyForManager(actor, pick(request.query as Record<string, string | undefined>, 'companyId', 'company_id'))
      : ownCompany(actor);
    return this.attendance.getWeekendRules(companyId);
  }

  @Put('weekend-rules')
  async saveWeekendRules(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertManager(actor);
    const companyId = companyForManager(actor, String(body.companyId || ''));
    await this.companyOrFail(companyId);
    const rawDays = Array.isArray(body.weekendDays) ? body.weekendDays : String(body.weekendDays ?? '').split(',');
    const weekendDays = rawDays
      .map((day) => Number(day))
      .filter((day, index, all) => Number.isInteger(day) && day >= 0 && day <= 6 && all.indexOf(day) === index);
    const allowed = ['all', 'none', 'alternate_2_4', 'alternate_1_3'];
    let saturdayRule = String(body.saturdayRule || 'none');
    if (!allowed.includes(saturdayRule)) throw new BadRequestException('saturdayRule is not valid.');
    if (!weekendDays.includes(6)) saturdayRule = 'none';
    if (weekendDays.includes(6) && saturdayRule === 'none') saturdayRule = 'all';
    const rules = await this.attendance.saveWeekendRules(companyId, weekendDays, saturdayRule);
    return { message: 'Weekend rules saved.', ...rules };
  }

  @Get('holidays')
  async holidays(@Req() request: Request) {
    const actor = actorOf(request);
    if (!canManageAttendance(actor)) assertOwnAttendance(actor);
    const query = request.query as Record<string, string | undefined>;
    const companyId = canManageAttendance(actor)
      ? companyForManager(actor, pick(query, 'companyId', 'company_id'))
      : ownCompany(actor);
    const year = pick(query, 'year');
    return { data: await this.attendance.listHolidays(companyId, year ? readYear(year) : undefined) };
  }

  @Post('holidays')
  async addHoliday(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertManager(actor);
    const companyId = companyForManager(actor, String(body.companyId || ''));
    await this.companyOrFail(companyId);
    const holiday = await this.attendance.createHoliday(companyId, String(body.date || ''), String(body.name || ''));
    return { message: 'Holiday saved.', holiday };
  }

  @Delete('holidays/:holidayId')
  async removeHoliday(@Param('holidayId') holidayId: string, @Req() request: Request) {
    const actor = actorOf(request);
    assertManager(actor);
    const companyId = companyForManager(actor, pick(request.query as Record<string, string | undefined>, 'companyId', 'company_id'));
    await this.attendance.deleteHoliday(companyId, holidayId);
    return { message: 'Holiday deleted.' };
  }

  @Get('events')
  async events(@Req() request: Request) {
    const actor = actorOf(request);
    if (!canManageAttendance(actor)) assertOwnAttendance(actor);
    const query = request.query as Record<string, string | undefined>;
    const companyId = canManageAttendance(actor)
      ? companyForManager(actor, pick(query, 'companyId', 'company_id'))
      : ownCompany(actor);
    const year = pick(query, 'year');
    return { data: await this.attendance.listEvents(companyId, year ? readYear(year) : undefined) };
  }

  @Post('events')
  async addEvent(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertManager(actor);
    const companyId = companyForManager(actor, String(body.companyId || ''));
    await this.companyOrFail(companyId);
    const event = await this.attendance.createEvent(companyId, actor.id, {
      date: String(body.date || ''),
      title: String(body.title || body.name || ''),
      category: String(body.category || 'Other'),
      description: body.description ? String(body.description) : undefined,
    });
    return { message: 'Event saved.', event };
  }

  @Delete('events/:eventId')
  async removeEvent(@Param('eventId') eventId: string, @Req() request: Request) {
    const actor = actorOf(request);
    assertManager(actor);
    const companyId = companyForManager(actor, pick(request.query as Record<string, string | undefined>, 'companyId', 'company_id'));
    await this.attendance.deleteEvent(companyId, eventId);
    return { message: 'Event deleted.' };
  }

  @Get()
  async findAll(@Req() request: Request) {
    const actor = actorOf(request);
    const query = request.query as Record<string, string | undefined>;
    const employeeId = pick(query, 'employeeId', 'employee_id');
    const filters = readFilters(request);
    const rawDate = pick(query, 'date').toLowerCase();
    const wantsAll = rawDate === 'all' || pick(query, 'all').toLowerCase() === 'true';
    const hasDateFilter = Boolean(
      filters.date || filters.startDate || filters.endDate || (filters.month && filters.year),
    );
    const effectiveFilters = hasDateFilter || wantsAll ? filters : { ...filters, date: indiaToday() };
    if (!canManageAttendance(actor)) {
      assertOwnAttendance(actor);
      if (employeeId && employeeId !== actor.id) throw new ForbiddenException(ACCESS_DENIED);
      return this.attendance.findPage({
        companyId: ownCompany(actor),
        userId: actor.id,
        ...effectiveFilters,
        ...readPage(request),
      });
    }
    const companyId = companyForManager(actor, pick(query, 'companyId', 'company_id'));
    if (employeeId) await this.visiblePerson(actor, employeeId, companyId);
    return this.attendance.findPage({
      companyId,
      userId: employeeId || undefined,
      roles: visibleRoles(actor),
      departmentId: pick(query, 'departmentId', 'department_id') || undefined,
      ...effectiveFilters,
      ...readPage(request),
    });
  }

  @Get(':id')
  async findOne(@Param('id') id: string, @Req() request: Request) {
    return this.attendance.detail((await this.readable(actorOf(request), id)).id);
  }

  @Put(':id')
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertManager(actor);
    await this.readable(actor, id);
    const saved = await this.attendance.update(id, actor.id, {
      status: body.status == null ? undefined : readStatus(body.status),
      workMode: body.workMode == null ? undefined : readWorkMode(body.workMode),
      note: body.note === undefined ? undefined : readNote(body.note),
      reason: body.reason == null ? null : String(body.reason).trim().slice(0, 255),
    });
    return { message: 'Attendance updated.', ...saved };
  }

  @Post(':id/correction')
  async correct(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    assertManager(actor);
    const current = await this.readable(actor, id);
    const reason = String(body.reason || '').trim();
    if (reason.length < 3) throw new BadRequestException('reason is required.');
    const punches = readPunches(body.punches);
    const saved = await this.attendance.correct(id, actor.id, {
      reason: reason.slice(0, 255),
      status: body.status == null ? undefined : readStatus(body.status),
      workMode: body.workMode == null ? undefined : readWorkMode(body.workMode),
      note: body.note === undefined ? undefined : readNote(body.note),
      punches,
    });
    return { message: 'Attendance corrected.', ...saved };
  }

  private async readable(actor: UserRecord, id: string) {
    const attendance = await this.attendance.findOne(id);
    if (!canManageAttendance(actor)) {
      assertOwnAttendance(actor);
      if (attendance.userId !== actor.id || attendance.companyId !== actor.companyId) {
        throw new ForbiddenException(ACCESS_DENIED);
      }
      return attendance;
    }
    if (actor.role !== 'SUPER_ADMIN' && attendance.companyId !== actor.companyId) {
      throw new NotFoundException('Attendance not found.');
    }
    await this.visiblePerson(actor, attendance.userId, attendance.companyId);
    return attendance;
  }

  private async resolveEmployee(actor: UserRecord, employeeId: string, companyId: string, requireManager: boolean) {
    if (!canManageAttendance(actor)) {
      if (requireManager || (employeeId && employeeId !== actor.id)) throw new ForbiddenException(ACCESS_DENIED);
      assertOwnAttendance(actor);
      return { companyId: ownCompany(actor), userId: actor.id };
    }
    const scopedCompany = companyForManager(actor, companyId);
    const userId = employeeId || actor.id;
    if (userId !== actor.id) await this.visiblePerson(actor, userId, scopedCompany);
    return { companyId: scopedCompany, userId };
  }

  private async employeeInCompany(userId: string, companyId: string) {
    const employee = await this.users.findOne(userId);
    if (employee.companyId !== companyId) throw new NotFoundException('Employee not found.');
    return employee;
  }

  private async visiblePerson(actor: UserRecord, userId: string, companyId: string) {
    const employee = await this.employeeInCompany(userId, companyId);
    if (!visibleRoles(actor).includes(employee.role)) throw new ForbiddenException(ACCESS_DENIED);
    return employee;
  }

  private async companyOrFail(companyId: string) {
    try {
      return await this.companies.findOne(companyId);
    } catch {
      throw new BadRequestException('Company was not found.');
    }
  }
}

function visibleRoles(_actor: UserRecord): UserRole[] {
  return ['HR', 'MANAGER', 'EMPLOYEE'];
}

function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

function canManageAttendance(actor: UserRecord) {
  return hasPermission(actor.role, 'company.manage') || hasPermission(actor.role, 'attendance.manage');
}

function assertCompanyAttendance(actor: UserRecord) {
  assertAccess(actor.role, 'company.manage', 'attendance.manage');
}

function assertOwnAttendance(actor: UserRecord) {
  if (!canClock(actor)) throw new ForbiddenException(ACCESS_DENIED);
}

function assertManager(actor: UserRecord) {
  assertCompanyAttendance(actor);
}

function canClock(actor: UserRecord) {
  return actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN';
}

function assertCanClock(actor: UserRecord) {
  if (!canClock(actor)) throw new ForbiddenException(ACCESS_DENIED);
}

function blockedClock<T extends { logic: { next: string; blocked: boolean; blockedReason: string | null; clockAction: 'in' | 'out' | null; breakAction: 'in' | 'out' | null } }>(view: T) {
  return {
    ...view,
    logic: {
      ...view.logic,
      next: 'blocked',
      blocked: true,
      blockedReason: ACCESS_DENIED,
      clockAction: null,
      breakAction: null,
    },
  };
}

function assertActive(actor: UserRecord) {
  if (actor.status !== 'Active') throw new ForbiddenException('Inactive users cannot clock in.');
}

function ownCompany(actor: UserRecord) {
  if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
  return actor.companyId;
}

function companyForManager(actor: UserRecord, requested: string) {
  if (actor.role === 'SUPER_ADMIN') {
    const companyId = requested.trim() || actor.companyId || '';
    if (!companyId) throw new BadRequestException('companyId is required.');
    return companyId;
  }
  return ownCompany(actor);
}

function pick(query: Record<string, string | undefined>, ...keys: string[]) {
  for (const key of keys) {
    const value = query[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function readPage(request: Request) {
  const query = request.query as Record<string, string | undefined>;
  return {
    page: Math.max(1, Number(pick(query, 'page') || '1') || 1),
    limit: Math.min(50, Math.max(1, Number(pick(query, 'limit') || '10') || 10)),
  };
}

function readFilters(request: Request) {
  const query = request.query as Record<string, string | undefined>;
  const status = pick(query, 'status');
  if (status && !ATTENDANCE_STATUSES.includes(status as AttendanceStatus)) {
    throw new BadRequestException(`status must be one of: ${ATTENDANCE_STATUSES.join(', ')}.`);
  }
  const monthText = pick(query, 'month');
  const yearText = pick(query, 'year');
  const rawDate = pick(query, 'date');
  const normalizedDate =
    rawDate.toLowerCase() === 'all'
      ? undefined
      : rawDate.toLowerCase() === 'today'
        ? indiaToday()
        : readDate(rawDate, 'date');
  return {
    date: normalizedDate,
    startDate: readDate(pick(query, 'startDate', 'start_date'), 'start_date'),
    endDate: readDate(pick(query, 'endDate', 'end_date'), 'end_date'),
    month: monthText ? readMonth(monthText) : undefined,
    year: yearText ? readYear(yearText) : undefined,
    status: status || undefined,
  };
}

function readPeriod(request: Request) {
  const query = request.query as Record<string, string | undefined>;
  const now = indiaToday().split('-').map(Number);
  return {
    month: pick(query, 'month') ? readMonth(pick(query, 'month')) : now[1],
    year: pick(query, 'year') ? readYear(pick(query, 'year')) : now[0],
  };
}

function readDate(value: string, label: string) {
  if (!value) return undefined;
  if (!isRealDate(value)) throw new BadRequestException(`${label} must be YYYY-MM-DD.`);
  return value;
}

function readMonth(value: string) {
  const month = Number(value);
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new BadRequestException('month must be 1 to 12.');
  return month;
}

function readYear(value: string) {
  const year = Number(value);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new BadRequestException('year is invalid.');
  return year;
}

function readStatus(value: unknown): AttendanceStatus {
  const status = String(value || '').trim();
  if (!ATTENDANCE_STATUSES.includes(status as AttendanceStatus)) {
    throw new BadRequestException(`status must be one of: ${ATTENDANCE_STATUSES.join(', ')}.`);
  }
  return status as AttendanceStatus;
}

function readWorkMode(value: unknown, fallback?: WorkMode): WorkMode {
  const text = String(value || '').trim().toLowerCase();
  if (!text && fallback) return fallback;
  if (['office', 'onsite', 'on-site'].includes(text)) return 'Office';
  if (['wfh', 'work from home', 'home'].includes(text)) return 'Work From Home';
  throw new BadRequestException('workMode must be Office or Work From Home.');
}

function readNote(value: unknown) {
  if (value == null) return null;
  const note = String(value).trim();
  return note ? note.slice(0, 255) : null;
}

function readFaceVector(value: unknown) {
  const parsed = typeof value === 'string' ? safeJson(value) : value;
  if (!Array.isArray(parsed) || parsed.length < 64 || parsed.length > 256) {
    throw new BadRequestException('A live face selfie is required.');
  }
  const numbers = parsed.map((item) => Number(item));
  if (numbers.some((item) => !Number.isFinite(item))) throw new BadRequestException('A live face selfie is required.');
  return numbers;
}

function safeJson(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function unitFace(values: number[]) {
  let sum = 0;
  for (const value of values) sum += value * value;
  const norm = Math.sqrt(sum) || 1;
  return values.map((value) => value / norm);
}

function faceDistance(saved: number[], live: number[]) {
  if (saved.length !== live.length) return 1;
  const left = unitFace(saved);
  const right = unitFace(live);
  let sum = 0;
  for (let index = 0; index < left.length; index += 1) {
    const delta = left[index] - right[index];
    sum += delta * delta;
  }
  return Math.sqrt(sum);
}

function metersBetween(lat1: number, lon1: number, lat2: number, lon2: number) {
  const earth = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(earth * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function readPunches(value: unknown) {
  if (value == null) return undefined;
  if (!Array.isArray(value)) throw new BadRequestException('punches must be a list.');
  return value.map((item) => {
    const row = item as { type?: unknown; punchedAt?: unknown };
    const type = String(row.type || '').trim().toUpperCase();
    if (type !== 'IN' && type !== 'OUT') throw new BadRequestException('Each punch type must be IN or OUT.');
    const at = new Date(String(row.punchedAt || ''));
    if (Number.isNaN(at.getTime())) throw new BadRequestException('Each punch needs a valid punchedAt time.');
    return { type: type as PunchType, at };
  });
}

function decodeImageDataUrl(value: unknown): Buffer | null {
  const text = String(value || '').trim();
  const match = text.match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/);
  if (!match) return null;
  try {
    return Buffer.from(match[1], 'base64');
  } catch {
    return null;
  }
}

function extractFrameBuffer(request: Request | undefined, body: Record<string, unknown>): Buffer | null {
  const files = (request as (Request & { files?: { photo?: Express.Multer.File[]; file?: Express.Multer.File[] } }) | undefined)?.files;
  const uploaded = files?.photo?.[0] || files?.file?.[0];
  if (uploaded?.buffer?.length) return uploaded.buffer;
  return decodeImageDataUrl(body?.imageDataUrl) || decodeImageDataUrl(body?.photo);
}

function extractChallengeBuffers(request: Request | undefined, body: Record<string, unknown>): Buffer[] {
  const files = (request as (Request & { files?: { challengeFrames?: Express.Multer.File[] } }) | undefined)?.files;
  if (files?.challengeFrames?.length) {
    return files.challengeFrames.map((f) => f.buffer).filter((b) => b?.length);
  }
  if (Array.isArray(body?.challengeDataUrls)) {
    return body.challengeDataUrls
      .slice(0, 3)
      .map((u) => decodeImageDataUrl(u))
      .filter((b): b is Buffer => Boolean(b?.length));
  }
  return [];
}
