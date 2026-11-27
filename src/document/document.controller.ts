import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ACCESS_DENIED, hasPermission } from '../permission/permission.model.js';
import { CloudinaryService } from '../service/cloudinary.service.js';
import type { UserRecord } from '../user/user.model.js';
import { AccessTokenGuard } from '../user/user.guard.js';
import { UserService } from '../user/user.service.js';
import { CompanyService } from '../company/company.service.js';
import { DocumentService } from './document.service.js';

@Controller('documents')
export class DocumentController {
  constructor(
    private readonly documents: DocumentService,
    private readonly users: UserService,
    private readonly companies: CompanyService,
    private readonly files: CloudinaryService,
  ) {}

  @Post()
  @UseGuards(AccessTokenGuard)
  async create(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    const title = String(body.title || '').trim();
    if (!title) throw new BadRequestException('title is required.');

    const manager = canManageDocuments(actor);
    const companyId = manager && actor.role === 'SUPER_ADMIN' ? String(body.companyId || '').trim() : actor.companyId || '';
    if (!companyId) {
      throw new BadRequestException(actor.role === 'SUPER_ADMIN' ? 'companyId is required.' : 'Your account is not linked to a company.');
    }
    await this.companyOrFail(companyId);

    let userId = String(body.userId || '').trim();
    if (!manager) userId = actor.id;
    if (userId) {
      const employee = await this.users.findOne(userId);
      if (employee.companyId !== companyId) throw new BadRequestException('That user is not in this company.');
    }

    const file = readUpload(request, 'file');
    if (!file) throw new BadRequestException('file is required.');
    const fileUrl = await this.files.uploadDocument(file);

    const document = await this.documents.create({
      companyId,
      userId: userId || null,
      uploadedBy: actor.id,
      title,
      fileName: file.originalname || 'document',
      fileUrl,
      mimeType: file.mimetype || 'application/octet-stream',
    });

    return {
      message: userId ? 'Employee document saved.' : 'Company document saved.',
      document,
    };
  }

  @Get()
  @UseGuards(AccessTokenGuard)
  findAll(
    @Req() request: Request,
    @Query('companyId') companyId = '',
    @Query('userId') userId = '',
    @Query('scope') scope = '',
    @Query('page') page = '1',
    @Query('limit') limit = '10',
  ) {
    const actor = (request as Request & { user: UserRecord }).user;
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(limit) || 10));
    const canManage = canManageDocuments(actor);
    if (!canManage) {
      if (!actor.companyId) return { data: [], page: pageNumber, limit: pageSize, total: 0, totalPages: 1 };
      return this.documents.findPage({
        companyId: actor.companyId,
        scope: scope.trim(),
        page: pageNumber,
        limit: pageSize,
        viewerUserId: actor.id,
      });
    }
    const scopedCompanyId = actor.role === 'SUPER_ADMIN' ? companyId.trim() || undefined : actor.companyId || undefined;
    if (actor.role !== 'SUPER_ADMIN' && !scopedCompanyId) {
      return { data: [], page: pageNumber, limit: pageSize, total: 0, totalPages: 1 };
    }
    return this.documents.findPage({
      companyId: scopedCompanyId,
      userId: userId.trim() || undefined,
      scope: scope.trim(),
      page: pageNumber,
      limit: pageSize,
    });
  }

  @Get(':id')
  @UseGuards(AccessTokenGuard)
  async findOne(@Param('id') id: string, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    const document = await this.documents.findOne(id);
    if (!canManageDocuments(actor)) {
      const ownFile = !document.userId || document.userId === actor.id;
      if (document.companyId !== actor.companyId || !ownFile) {
        throw new NotFoundException('Document not found.');
      }
      return document;
    }
    if (actor.role !== 'SUPER_ADMIN' && document.companyId !== actor.companyId) {
      throw new NotFoundException('Document not found.');
    }
    return document;
  }

  @Patch(':id')
  @UseGuards(AccessTokenGuard)
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    const current = await this.readableDocument(actor, id);
    this.assertCanChange(actor, current);
    const title = String(body.title || current.title).trim();
    if (!title) throw new BadRequestException('title is required.');

    let userId = current.userId || '';
    if (canManageDocuments(actor)) {
      userId = body.userId == null ? userId : String(body.userId).trim();
      if (userId) {
        const employee = await this.users.findOne(userId);
        if (employee.companyId !== current.companyId) throw new BadRequestException('That user is not in this company.');
      }
    }

    const file = readUpload(request, 'file');
    const fileUrl = file ? await this.files.uploadDocument(file) : current.fileUrl;
    const document = await this.documents.update(id, {
      title,
      userId: userId || null,
      fileName: file?.originalname || current.fileName,
      fileUrl,
      mimeType: file?.mimetype || current.mimeType,
    });
    return { message: 'Document updated.', document };
  }

  @Delete(':id')
  @UseGuards(AccessTokenGuard)
  async remove(@Param('id') id: string, @Req() request: Request) {
    const actor = (request as Request & { user: UserRecord }).user;
    const current = await this.readableDocument(actor, id);
    this.assertCanChange(actor, current);
    await this.documents.delete(id);
    return { message: 'Document deleted.' };
  }

  private async readableDocument(actor: UserRecord, id: string) {
    const document = await this.documents.findOne(id);
    if (!canManageDocuments(actor)) {
      const visible = !document.userId || document.userId === actor.id;
      if (document.companyId !== actor.companyId || !visible) throw new NotFoundException('Document not found.');
      return document;
    }
    if (actor.role !== 'SUPER_ADMIN' && document.companyId !== actor.companyId) {
      throw new NotFoundException('Document not found.');
    }
    return document;
  }

  private assertCanChange(actor: UserRecord, document: { companyId: string; uploadedBy: string | null }) {
    if (canManageDocuments(actor)) {
      if (actor.role !== 'SUPER_ADMIN' && document.companyId !== actor.companyId) {
        throw new ForbiddenException(ACCESS_DENIED);
      }
      return;
    }
    if (document.uploadedBy !== actor.id) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
  }

  private async companyOrFail(companyId: string) {
    try {
      return await this.companies.findOne(companyId);
    } catch {
      throw new BadRequestException('Company was not found.');
    }
  }
}

function canManageDocuments(actor: UserRecord) {
  return actor.role === 'SUPER_ADMIN' || actor.role === 'ADMIN' || actor.role === 'HR';
}

function readUpload(request: Request, field: string) {
  const files = (request as Request & { files?: Record<string, Express.Multer.File[]> }).files;
  return files?.[field]?.[0];
}
