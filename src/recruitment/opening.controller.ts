import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { CloudinaryService } from '../service/cloudinary.service.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { actorOf, companyFor } from './recruitment.access.js';
import { EMPLOYMENT_TYPES, OPENING_STATUSES, type EmploymentType, type OpeningStatus } from './recruitment.model.js';
import { RecruitmentService } from './recruitment.service.js';

@Controller('openings')
export class OpeningController {
  constructor(
    private readonly recruitment: RecruitmentService,
    private readonly files: CloudinaryService,
  ) {}

  @Post()
  @UseGuards(AccessTokenGuard)
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = actorOf(request);
    const companyId = await companyFor(actor);
    const input = readOpening(body, true);
    if (!input.title || !input.description || !input.employmentType || input.vacancy == null) {
      throw new BadRequestException('title and description are required.');
    }
    const opening = await this.recruitment.createOpening(companyId, actor.id, {
      title: input.title,
      description: input.description,
      requirements: input.requirements ?? null,
      location: input.location ?? null,
      employmentType: input.employmentType,
      vacancy: input.vacancy,
    });
    return { message: 'Job opening created.', opening };
  }

  @Get()
  @UseGuards(AccessTokenGuard)
  async list(@Req() request: Request, @Query('page') page = '1', @Query('limit') limit = '10', @Query('status') status = '') {
    const companyId = await companyFor(actorOf(request), 'view');
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(limit) || 10));
    return this.recruitment.listOpenings(companyId, pageNumber, pageSize, readOptionalStatus(status));
  }

  @Get(':id/public')
  publicOpening(@Param('id') id: string) {
    return this.recruitment.publicOpening(id);
  }

  @Post(':id/apply')
  async apply(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const opening = await this.recruitment.openForApply(id);
    const candidate = readCandidate(body);
    if (await this.recruitment.emailAlreadyApplied(opening.id, candidate.email)) {
      throw new ConflictException('This email has already applied for this opening.');
    }
    const resume = readUpload(request, 'resume');
    if (!resume) throw new BadRequestException('resume is required.');
    assertCandidateFile(resume, 'Resume must be a PDF, Word, or image file.');
    const extras = readUploads(request, 'documents');
    for (const file of extras) assertCandidateFile(file, 'Document must be a PDF, Word, or image file.');

    const uploadedResume = await this.files.uploadDocument(resume);
    const uploadedExtras = [];
    for (const file of extras) {
      uploadedExtras.push({
        label: 'Document',
        fileName: file.originalname || 'document',
        fileUrl: await this.files.uploadDocument(file),
        mimeType: file.mimetype || 'application/octet-stream',
      });
    }

    const application = await this.recruitment.createApplication({
      companyId: opening.companyId,
      openingId: opening.id,
      ...candidate,
      files: [
        {
          label: 'Resume',
          fileName: resume.originalname || 'resume',
          fileUrl: uploadedResume,
          mimeType: resume.mimetype || 'application/octet-stream',
        },
        ...uploadedExtras,
      ],
    });
    return {
      message: 'Application submitted.',
      application: {
        id: application.id,
        openingId: application.openingId,
        email: application.email,
        status: application.status,
        appliedAt: application.appliedAt,
      },
    };
  }

  @Get(':id')
  @UseGuards(AccessTokenGuard)
  async findOne(@Param('id') id: string, @Req() request: Request) {
    return this.recruitment.getOpening(await companyFor(actorOf(request), 'view'), id);
  }

  @Patch(':id')
  @UseGuards(AccessTokenGuard)
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const opening = await this.recruitment.updateOpening(await companyFor(actorOf(request)), id, readOpening(body, false));
    return { message: 'Job opening updated.', opening };
  }

  @Delete(':id')
  @UseGuards(AccessTokenGuard)
  async remove(@Param('id') id: string, @Req() request: Request) {
    await this.recruitment.deleteOpening(await companyFor(actorOf(request)), id);
    return { message: 'Job opening deleted.' };
  }
}

function readOpening(body: Record<string, unknown>, creating: boolean) {
  const title = readText(body.title, 'title', creating ? 1 : 0, 120);
  const description = readText(body.description, 'description', creating ? 1 : 0, 4000);
  if (creating && (!title || !description)) throw new BadRequestException('title and description are required.');
  const requirements = body.requirements == null ? undefined : readText(body.requirements, 'requirements', 0, 4000);
  const location = body.location == null ? undefined : readText(body.location, 'location', 0, 120);
  return {
    title: title || undefined,
    description: description || undefined,
    requirements: requirements === undefined ? undefined : requirements || null,
    location: location === undefined ? undefined : location || null,
    employmentType: body.employmentType == null || body.employmentType === '' ? (creating ? 'Full Time' : undefined) : readEmployment(body.employmentType),
    vacancy: body.vacancy == null || body.vacancy === '' ? (creating ? 1 : undefined) : readVacancy(body.vacancy),
    status: body.status == null || body.status === '' ? undefined : readStatus(body.status),
  };
}

function readCandidate(body: Record<string, unknown>) {
  const firstName = readText(body.firstName, 'firstName', 1, 80);
  const lastName = readText(body.lastName, 'lastName', 1, 80);
  const email = String(body.email || '').trim().toLowerCase();
  const phone = String(body.phone || '').trim();
  if (!firstName || !lastName) throw new BadRequestException('firstName and lastName are required.');
  if (!email.includes('@') || email.length > 160) throw new BadRequestException('Enter a valid email.');
  if (!/^[0-9+\-() ]{7,20}$/.test(phone)) throw new BadRequestException('Enter a valid phone.');
  return {
    firstName,
    lastName,
    email,
    phone,
    experienceYears: readExperience(body.experienceYears),
    currentCompany: emptyToNull(readText(body.currentCompany, 'currentCompany', 0, 120)),
    noticePeriod: emptyToNull(readText(body.noticePeriod, 'noticePeriod', 0, 40)),
    coverNote: emptyToNull(readText(body.coverNote, 'coverNote', 0, 1000)),
  };
}

function readText(value: unknown, field: string, min: number, max: number) {
  if (value == null || value === '') return '';
  const text = String(value).trim();
  if (text.length < min || text.length > max) throw new BadRequestException(`${field} must be ${min} to ${max} characters.`);
  return text;
}

function readEmployment(value: unknown): EmploymentType {
  const text = String(value);
  if (!EMPLOYMENT_TYPES.includes(text as EmploymentType)) {
    throw new BadRequestException('employmentType must be Full Time, Part Time, Contract, or Intern.');
  }
  return text as EmploymentType;
}

function readStatus(value: unknown): OpeningStatus {
  const text = String(value);
  if (!OPENING_STATUSES.includes(text as OpeningStatus)) throw new BadRequestException('status must be Open or Closed.');
  return text as OpeningStatus;
}

function readOptionalStatus(value: string) {
  if (!value.trim()) return undefined;
  return readStatus(value);
}

function readVacancy(value: unknown) {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > 500) throw new BadRequestException('vacancy must be a whole number from 1 to 500.');
  return count;
}

function readExperience(value: unknown) {
  if (value == null || value === '') return null;
  const years = Number(value);
  if (!Number.isFinite(years) || years < 0 || years > 60) throw new BadRequestException('experienceYears must be a number from 0 to 60.');
  return Math.round(years * 10) / 10;
}

function emptyToNull(value: string) {
  return value || null;
}

function readUpload(request: Request, name: string) {
  const files = (request as Request & { files?: Record<string, Express.Multer.File[]> }).files;
  return files?.[name]?.[0];
}

function readUploads(request: Request, name: string) {
  const files = (request as Request & { files?: Record<string, Express.Multer.File[]> }).files;
  return files?.[name] || [];
}

function assertCandidateFile(file: Express.Multer.File, message: string) {
  const name = (file.originalname || '').toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();
  const mimeOk = ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/jpeg', 'image/png', 'image/webp'].includes(mime);
  const extensionOk = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.webp'].some((extension) => name.endsWith(extension));
  if (!file.buffer?.length || (!mimeOk && !extensionOk)) throw new BadRequestException(message);
}
