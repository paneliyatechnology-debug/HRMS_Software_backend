import { ForbiddenException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import { ACCESS_DENIED } from '../permission/permission.model.js';
import type { AiReportAttachment, AiToolContext } from './ai.model.js';
import { AiAuditService } from './ai-audit.service.js';
import { sanitizeCsvCell } from './ai.validation.js';

@Injectable()
export class AiReportService implements OnModuleInit, OnModuleDestroy {
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly audit: AiAuditService) {}

  onModuleInit() {
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredReports();
    }, 60 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  private getStorageDir(): string {
    return path.join(process.cwd(), 'storage', 'ai-reports');
  }

  private getExpiryHours(): number {
    return Math.max(1, Number(process.env.AI_REPORT_EXPIRY_HOURS) || 24);
  }

  async saveReportBuffer(
    ctx: AiToolContext,
    input: { reportType: string; fileName: string; fileType: 'pdf' | 'xlsx'; buffer: Buffer },
  ): Promise<AiReportAttachment> {
    await this.audit.ensureTable();
    const id = randomUUID();
    const companyId = ctx.companyId || 'platform';
    const dir = this.getStorageDir();
    await fs.mkdir(dir, { recursive: true });
    const safeFileName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = path.join(dir, `${id}_${safeFileName}`);
    await fs.writeFile(storagePath, input.buffer);

    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.getExpiryHours() * 60 * 60 * 1000);
    await db.query(
      `INSERT INTO ai_generated_reports
       (id, conversation_id, message_id, user_id, company_id, report_type, file_name, storage_path, file_size, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        ctx.conversationId,
        ctx.messageId,
        ctx.actor.id,
        companyId,
        input.reportType,
        safeFileName,
        storagePath,
        input.buffer.byteLength,
        expiresAt,
        now,
      ],
    );

    return {
      id,
      fileName: safeFileName,
      fileType: input.fileType,
      fileSize: input.buffer.byteLength,
      downloadUrl: `/api/ai/reports/${id}/download`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async getAuthorizedReportFile(
    reportId: string,
    userId: string,
    companyId: string | null,
  ): Promise<{ fileName: string; fileType: 'pdf' | 'xlsx'; buffer: Buffer }> {
    await this.audit.ensureTable();
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT * FROM ai_generated_reports WHERE id = ? LIMIT 1',
      [reportId],
    );
    const row = rows[0];
    if (!row) throw new NotFoundException('Report not found.');
    if (String(row.user_id) !== userId || (companyId && String(row.company_id) !== companyId)) {
      throw new ForbiddenException(ACCESS_DENIED);
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      throw new ForbiddenException('This report link has expired. Please generate a new report.');
    }
    const storagePath = String(row.storage_path || '');
    try {
      const buffer = await fs.readFile(storagePath);
      const fileName = String(row.file_name || 'report');
      const fileType = fileName.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'pdf';
      return { fileName, fileType, buffer };
    } catch {
      throw new NotFoundException('Report file is no longer available on disk.');
    }
  }

  async cleanupExpiredReports() {
    try {
      await this.audit.ensureTable();
      const [rows] = await db.query<RowDataPacket[]>(
        'SELECT id, storage_path FROM ai_generated_reports WHERE expires_at <= ?',
        [new Date()],
      );
      for (const r of rows) {
        if (r.storage_path) {
          await fs.unlink(String(r.storage_path)).catch(() => undefined);
        }
      }
      if (rows.length > 0) {
        await db.query('DELETE FROM ai_generated_reports WHERE expires_at <= ?', [new Date()]);
      }
    } catch {
      // ignore cleanup errors
    }
  }

  async buildExcelBuffer(input: {
    sheetName: string;
    title: string;
    subtitle: string;
    columns: Array<{ header: string; key: string; width?: number; numFmt?: string }>;
    rows: Array<Record<string, unknown>>;
    totalsRow?: Record<string, unknown>;
  }): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'HRMS AI Assistant';
    wb.created = new Date();
    const ws = wb.addWorksheet(input.sheetName.slice(0, 31) || 'Report');

    ws.addRow([sanitizeCsvCell(input.title)]);
    ws.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF065D35' } };
    ws.addRow([sanitizeCsvCell(input.subtitle)]);
    ws.getRow(2).font = { italic: true, size: 10, color: { argb: 'FF68766F' } };
    ws.addRow([]);

    const headerRowIndex = 4;
    ws.columns = input.columns.map((c) => ({
      key: c.key,
      width: c.width || 18,
    }));
    const headerRow = ws.getRow(headerRowIndex);
    headerRow.values = input.columns.map((c) => sanitizeCsvCell(c.header));
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF065D35' } };
    headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
    headerRow.height = 22;

    for (const row of input.rows) {
      const vals = input.columns.map((col) => {
        const raw = row[col.key];
        if (typeof raw === 'number') return raw;
        return sanitizeCsvCell(raw ?? '');
      });
      const added = ws.addRow(vals);
      input.columns.forEach((col, idx) => {
        if (col.numFmt && typeof row[col.key] === 'number') {
          added.getCell(idx + 1).numFmt = col.numFmt;
        }
      });
    }

    if (input.totalsRow) {
      const totVals = input.columns.map((col) => {
        const raw = input.totalsRow![col.key];
        if (typeof raw === 'number') return raw;
        return sanitizeCsvCell(raw ?? '');
      });
      const totRow = ws.addRow(totVals);
      totRow.font = { bold: true, color: { argb: 'FF065D35' } };
      totRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F5EC' } };
    }

    if (input.columns.length > 0) {
      ws.autoFilter = {
        from: { row: headerRowIndex, column: 1 },
        to: { row: headerRowIndex, column: input.columns.length },
      };
    }

    const out = await wb.xlsx.writeBuffer();
    return Buffer.from(out);
  }

  async buildTablePdfBuffer(input: {
    companyName: string;
    title: string;
    subtitle: string;
    headers: string[];
    colWidths: number[];
    rows: Array<Array<string | number>>;
    footerNote?: string;
  }): Promise<Buffer> {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const greenDark = rgb(0.024, 0.365, 0.208);
    const mint = rgb(0.91, 0.961, 0.925);
    const textDark = rgb(0.1, 0.14, 0.12);
    const muted = rgb(0.4, 0.45, 0.43);
    const border = rgb(0.85, 0.89, 0.87);

    const pageW = 842; // Landscape A4 for readable multi-column tables
    const pageH = 595;
    const margin = 32;

    let page = doc.addPage([pageW, pageH]);
    let y = pageH - 42;

    const drawHeader = () => {
      page.drawRectangle({ x: margin, y: pageH - 72, width: pageW - margin * 2, height: 42, color: greenDark });
      page.drawText(input.companyName.slice(0, 40), { x: margin + 14, y: pageH - 48, size: 13, font: bold, color: rgb(1, 1, 1) });
      page.drawText(input.title.slice(0, 50), { x: margin + 14, y: pageH - 64, size: 9.5, font, color: rgb(0.85, 0.96, 0.89) });
      page.drawText(input.subtitle.slice(0, 60), { x: pageW - margin - 260, y: pageH - 55, size: 9, font, color: rgb(0.9, 0.98, 0.93) });

      y = pageH - 96;
      page.drawRectangle({ x: margin, y: y - 4, width: pageW - margin * 2, height: 22, color: mint });
      let x = margin + 8;
      input.headers.forEach((h, idx) => {
        page.drawText(String(h).slice(0, 22), { x, y: y + 3, size: 8.5, font: bold, color: greenDark });
        x += input.colWidths[idx] || 80;
      });
      y -= 24;
    };

    drawHeader();

    for (const row of input.rows) {
      if (y < 52) {
        page = doc.addPage([pageW, pageH]);
        drawHeader();
      }
      let x = margin + 8;
      row.forEach((cell, idx) => {
        const w = input.colWidths[idx] || 80;
        const maxChars = Math.max(6, Math.floor(w / 5));
        page.drawText(String(cell ?? '').slice(0, maxChars), { x, y, size: 8, font, color: textDark });
        x += w;
      });
      page.drawLine({ start: { x: margin, y: y - 5 }, end: { x: pageW - margin, y: y - 5 }, thickness: 0.4, color: border });
      y -= 17;
    }

    if (input.footerNote) {
      if (y < 40) {
        page = doc.addPage([pageW, pageH]);
        y = pageH - 50;
      }
      page.drawText(input.footerNote.slice(0, 110), { x: margin, y: Math.max(24, y - 10), size: 8.5, font: bold, color: muted });
    }

    const bytes = await doc.save();
    return Buffer.from(bytes);
  }
}
