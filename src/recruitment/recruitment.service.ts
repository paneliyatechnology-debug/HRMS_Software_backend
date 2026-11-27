import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import {
  APPLICATION_STATUSES,
  type ApplicationFile,
  type ApplicationFileInput,
  type ApplicationRecord,
  type ApplicationStatus,
  type EmploymentType,
  type OfferRecord,
  type OpeningRecord,
  type OpeningStatus,
  type PublicOpening,
} from './recruitment.model.js';

interface OpeningRow extends RowDataPacket {
  id: string;
  companyId: string;
  companyName: string | null;
  title: string;
  description: string;
  requirements: string | null;
  location: string | null;
  employmentType: EmploymentType;
  vacancy: number;
  status: OpeningStatus;
  applicationCount: number;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

interface ApplicationRow extends RowDataPacket {
  id: string;
  companyId: string;
  openingId: string;
  openingTitle: string | null;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  experienceYears: string | number | null;
  currentCompany: string | null;
  noticePeriod: string | null;
  coverNote: string | null;
  status: ApplicationStatus;
  interviewerId: string | null;
  interviewerName: string | null;
  hiredUserId: string | null;
  appliedAt: Date;
  updatedAt: Date;
}

interface OfferRow extends RowDataPacket {
  id: string;
  applicationId: string;
  openingId: string;
  candidateName: string;
  email: string;
  designation: string;
  joiningDate: string;
  location: string | null;
  employmentType: EmploymentType;
  reportingTo: string | null;
  basicSalary: string | number;
  hra: string | number;
  allowances: string | number;
  bonus: string | number;
  deductions: string | number;
  monthlySalary: string | number;
  netSalary: string | number;
  pdfUrl: string | null;
  pdfName: string;
  sentByName: string;
  sentByRole: string;
  sentAt: Date;
  verifiedAt: Date | null;
}

interface FileRow extends RowDataPacket {
  id: string;
  applicationId: string;
  label: string;
  fileName: string;
  fileUrl: string;
  mimeType: string;
}

const OPENING_SELECT = `SELECT o.id, o.companyId, c.name AS companyName, o.title, o.description, o.requirements, o.location,
  o.employmentType, o.vacancy, o.status, o.createdBy, o.createdAt, o.updatedAt,
  (SELECT COUNT(*) FROM applications a WHERE a.openingId = o.id) AS applicationCount
  FROM job_openings o
  LEFT JOIN companies c ON c.id = o.companyId`;

const APPLICATION_SELECT = `SELECT a.id, a.companyId, a.openingId, o.title AS openingTitle, a.firstName, a.lastName, a.email, a.phone,
  a.experienceYears, a.currentCompany, a.noticePeriod, a.coverNote, a.status, a.interviewerId, a.interviewerName, a.hiredUserId, a.appliedAt, a.updatedAt
  FROM applications a
  LEFT JOIN job_openings o ON o.id = a.openingId`;

const OFFER_SELECT = `SELECT id, applicationId, openingId, candidateName, email, designation,
  DATE_FORMAT(joiningDate, '%Y-%m-%d') AS joiningDate, location, employmentType, reportingTo,
  basicSalary, hra, allowances, bonus, deductions, monthlySalary, netSalary, pdfUrl, pdfName, sentByName, sentByRole, sentAt, verifiedAt
  FROM offer_letters`;

const toOpening = (row: OpeningRow): OpeningRecord => ({
  id: row.id,
  companyId: row.companyId,
  companyName: row.companyName,
  title: row.title,
  description: row.description,
  requirements: row.requirements,
  location: row.location,
  employmentType: row.employmentType,
  vacancy: Number(row.vacancy),
  status: row.status,
  applicationCount: Number(row.applicationCount || 0),
  createdBy: row.createdBy,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

const toPublicOpening = (opening: OpeningRecord): PublicOpening => ({
  id: opening.id,
  title: opening.title,
  description: opening.description,
  requirements: opening.requirements,
  location: opening.location,
  employmentType: opening.employmentType,
  vacancy: opening.vacancy,
  status: opening.status,
  companyName: opening.companyName,
});

export function nextStatuses(status: ApplicationStatus): ApplicationStatus[] {
  if (status === 'Applied') return ['Shortlisted', 'Rejected'];
  if (status === 'Shortlisted') return ['Interview', 'Rejected'];
  if (status === 'Interview') return ['Selected', 'Rejected'];
  return [];
}

@Injectable()
export class RecruitmentService {
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS job_openings (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        title VARCHAR(120) NOT NULL,
        description VARCHAR(4000) NOT NULL,
        requirements VARCHAR(4000) NULL,
        location VARCHAR(120) NULL,
        employmentType ENUM('Full Time','Part Time','Contract','Intern') NOT NULL DEFAULT 'Full Time',
        vacancy INT NOT NULL DEFAULT 1,
        status ENUM('Open','Closed') NOT NULL DEFAULT 'Open',
        createdBy VARCHAR(36) NOT NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_openings_company (companyId, status)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS applications (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        openingId VARCHAR(36) NOT NULL,
        firstName VARCHAR(80) NOT NULL,
        lastName VARCHAR(80) NOT NULL,
        email VARCHAR(160) NOT NULL,
        phone VARCHAR(20) NOT NULL,
        experienceYears DECIMAL(4,1) NULL,
        currentCompany VARCHAR(120) NULL,
        noticePeriod VARCHAR(40) NULL,
        coverNote VARCHAR(1000) NULL,
        interviewerId VARCHAR(36) NULL,
        interviewerName VARCHAR(160) NULL,
        hiredUserId VARCHAR(36) NULL,
        status ENUM('Applied','Shortlisted','Interview','Selected','Rejected') NOT NULL DEFAULT 'Applied',
        appliedAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_application_email (openingId, email),
        KEY idx_applications_company (companyId, status)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS application_files (
        id VARCHAR(36) NOT NULL,
        applicationId VARCHAR(36) NOT NULL,
        label VARCHAR(40) NOT NULL,
        fileName VARCHAR(255) NOT NULL,
        fileUrl VARCHAR(500) NOT NULL,
        mimeType VARCHAR(120) NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_application_files (applicationId)
      )
    `);
    for (const column of [
      'ADD COLUMN interviewerId VARCHAR(36) NULL AFTER coverNote',
      'ADD COLUMN interviewerName VARCHAR(160) NULL AFTER interviewerId',
      'ADD COLUMN hiredUserId VARCHAR(36) NULL AFTER interviewerName',
    ]) {
      try {
        await db.query(`ALTER TABLE applications ${column}`);
      } catch (error: any) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS offer_letters (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        applicationId VARCHAR(36) NOT NULL,
        openingId VARCHAR(36) NOT NULL,
        candidateName VARCHAR(160) NOT NULL,
        email VARCHAR(160) NOT NULL,
        designation VARCHAR(120) NOT NULL,
        joiningDate DATE NOT NULL,
        location VARCHAR(120) NULL,
        employmentType ENUM('Full Time','Part Time','Contract','Intern') NOT NULL,
        reportingTo VARCHAR(120) NULL,
        basicSalary DECIMAL(12,2) NOT NULL,
        hra DECIMAL(12,2) NOT NULL DEFAULT 0,
        allowances DECIMAL(12,2) NOT NULL DEFAULT 0,
        bonus DECIMAL(12,2) NOT NULL DEFAULT 0,
        deductions DECIMAL(12,2) NOT NULL DEFAULT 0,
        monthlySalary DECIMAL(12,2) NOT NULL,
        netSalary DECIMAL(12,2) NOT NULL,
        pdfUrl VARCHAR(500) NULL,
        pdfName VARCHAR(255) NOT NULL,
        sentBy VARCHAR(36) NOT NULL,
        sentByName VARCHAR(160) NOT NULL,
        sentByRole VARCHAR(40) NOT NULL,
        sentAt DATETIME NOT NULL,
        verificationToken VARCHAR(64) NULL,
        verifiedAt DATETIME NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_offer_application (applicationId),
        UNIQUE KEY uq_offer_token (verificationToken)
      )
    `);
    for (const column of [
      'ADD COLUMN verificationToken VARCHAR(64) NULL AFTER sentAt',
      'ADD COLUMN verifiedAt DATETIME NULL AFTER verificationToken',
    ]) {
      try {
        await db.query(`ALTER TABLE offer_letters ${column}`);
      } catch (error: any) {
        if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
    try {
      await db.query('ALTER TABLE offer_letters ADD UNIQUE KEY uq_offer_token (verificationToken)');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_KEYNAME') throw error;
    }
  }

  async createOpening(companyId: string, createdBy: string, input: {
    title: string;
    description: string;
    requirements: string | null;
    location: string | null;
    employmentType: EmploymentType;
    vacancy: number;
  }) {
    const id = crypto.randomUUID();
    const now = new Date();
    await db.query(
      `INSERT INTO job_openings
        (id, companyId, title, description, requirements, location, employmentType, vacancy, status, createdBy, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?, ?)`,
      [id, companyId, input.title, input.description, input.requirements, input.location, input.employmentType, input.vacancy, createdBy, now, now],
    );
    return this.opening(companyId, id);
  }

  async listOpenings(companyId: string, page: number, limit: number, status?: OpeningStatus) {
    const where = ['o.companyId = ?'];
    const params: Array<string | number> = [companyId];
    if (status) {
      where.push('o.status = ?');
      params.push(status);
    }
    const [countRows] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM job_openings o WHERE ${where.join(' AND ')}`,
      params,
    );
    const total = Number(countRows[0]?.total || 0);
    const [rows] = await db.query<OpeningRow[]>(
      `${OPENING_SELECT} WHERE ${where.join(' AND ')} ORDER BY o.createdAt DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit],
    );
    return { data: rows.map(toOpening), page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  async getOpening(companyId: string, id: string) {
    return this.opening(companyId, id);
  }

  async publicOpening(id: string) {
    const opening = await this.openingById(id);
    return toPublicOpening(opening);
  }

  async updateOpening(companyId: string, id: string, input: {
    title?: string;
    description?: string;
    requirements?: string | null;
    location?: string | null;
    employmentType?: EmploymentType;
    vacancy?: number;
    status?: OpeningStatus;
  }) {
    await this.opening(companyId, id);
    const sets: string[] = [];
    const params: Array<string | number | Date | null> = [];
    for (const [column, value] of Object.entries(input)) {
      if (value === undefined) continue;
      sets.push(`${column} = ?`);
      params.push(value);
    }
    if (sets.length) {
      sets.push('updatedAt = ?');
      params.push(new Date());
      params.push(id, companyId);
      await db.query(`UPDATE job_openings SET ${sets.join(', ')} WHERE id = ? AND companyId = ?`, params);
    }
    return this.opening(companyId, id);
  }

  async deleteOpening(companyId: string, id: string) {
    const opening = await this.opening(companyId, id);
    if (opening.applicationCount > 0) {
      throw new BadRequestException('This opening has applications. Close it instead of deleting it.');
    }
    await db.query('DELETE FROM job_openings WHERE id = ? AND companyId = ?', [id, companyId]);
  }

  async openForApply(id: string) {
    const opening = await this.openingById(id);
    if (opening.status !== 'Open') throw new BadRequestException('This opening is not accepting applications.');
    return opening;
  }

  async emailAlreadyApplied(openingId: string, email: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT id FROM applications WHERE openingId = ? AND email = ? LIMIT 1',
      [openingId, email],
    );
    return Boolean(rows[0]);
  }

  async createApplication(input: {
    companyId: string;
    openingId: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    experienceYears: number | null;
    currentCompany: string | null;
    noticePeriod: string | null;
    coverNote: string | null;
    files: ApplicationFileInput[];
  }) {
    const connection = await db.getConnection();
    const id = crypto.randomUUID();
    const now = new Date();
    try {
      await connection.beginTransaction();
      await connection.query(
        `INSERT INTO applications
          (id, companyId, openingId, firstName, lastName, email, phone, experienceYears, currentCompany, noticePeriod, coverNote, status, appliedAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Applied', ?, ?)`,
        [
          id,
          input.companyId,
          input.openingId,
          input.firstName,
          input.lastName,
          input.email,
          input.phone,
          input.experienceYears,
          input.currentCompany,
          input.noticePeriod,
          input.coverNote,
          now,
          now,
        ],
      );
      for (const file of input.files) {
        await connection.query(
          `INSERT INTO application_files (id, applicationId, label, fileName, fileUrl, mimeType, createdAt)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [crypto.randomUUID(), id, file.label, file.fileName, file.fileUrl, file.mimeType, now],
        );
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if (isDuplicate(error)) throw new ConflictException('This email has already applied for this opening.');
      throw error;
    } finally {
      connection.release();
    }
    return this.application(input.companyId, id);
  }

  async listApplications(companyId: string, page: number, limit: number, filter: { openingId?: string; status?: ApplicationStatus }) {
    const where = ['a.companyId = ?'];
    const params: Array<string | number> = [companyId];
    if (filter.openingId) {
      where.push('a.openingId = ?');
      params.push(filter.openingId);
    }
    if (filter.status) {
      where.push('a.status = ?');
      params.push(filter.status);
    }
    const [countRows] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM applications a WHERE ${where.join(' AND ')}`,
      params,
    );
    const total = Number(countRows[0]?.total || 0);
    const [rows] = await db.query<ApplicationRow[]>(
      `${APPLICATION_SELECT} WHERE ${where.join(' AND ')} ORDER BY a.appliedAt DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit],
    );
    const data = [];
    for (const row of rows) data.push(await this.toApplication(row));
    return { data, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  async getApplication(companyId: string, id: string) {
    return this.application(companyId, id);
  }

  async updateStatus(companyId: string, id: string, status: ApplicationStatus, interviewerId?: string) {
    const current = await this.application(companyId, id);
    const allowed = nextStatuses(current.status);
    if (!allowed.length) throw new BadRequestException(`This application is already ${current.status}.`);
    if (!allowed.includes(status)) {
      throw new BadRequestException(`Status can move from ${current.status} to ${allowed.join(' or ')}.`);
    }
    if (!APPLICATION_STATUSES.includes(status)) throw new BadRequestException('Status is invalid.');
    const interviewer = status === 'Interview' && interviewerId ? await this.interviewer(companyId, interviewerId) : null;
    if (interviewer) {
      await db.query(
        'UPDATE applications SET status = ?, interviewerId = ?, interviewerName = ?, updatedAt = ? WHERE id = ? AND companyId = ?',
        [status, interviewer.id, interviewer.name, new Date(), id, companyId],
      );
    } else {
      await db.query('UPDATE applications SET status = ?, updatedAt = ? WHERE id = ? AND companyId = ?', [status, new Date(), id, companyId]);
    }
    return this.application(companyId, id);
  }

  async verifyOfferEmail(token: string) {
    const clean = token.trim();
    if (!clean) throw new BadRequestException('Verification link is missing.');
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT o.id, o.candidateName, o.verifiedAt, c.name AS companyName
       FROM offer_letters o
       LEFT JOIN companies c ON c.id = o.companyId
       WHERE o.verificationToken = ? LIMIT 1`,
      [clean],
    );
    const offer = rows[0];
    if (!offer) throw new NotFoundException('This verification link is not valid.');
    if (!offer.verifiedAt) {
      await db.query('UPDATE offer_letters SET verifiedAt = ?, updatedAt = ? WHERE id = ?', [new Date(), new Date(), offer.id]);
    }
    return {
      candidateName: String(offer.candidateName || 'Candidate'),
      companyName: String(offer.companyName || 'the company'),
      already: Boolean(offer.verifiedAt),
    };
  }

  async assertReadyToHire(companyId: string, applicationId: string) {
    const application = await this.application(companyId, applicationId);
    if (application.status !== 'Selected') throw new BadRequestException('Only a selected candidate can be added as an employee.');
    if (!application.offer) throw new BadRequestException('Send the offer letter before adding this candidate.');
    if (!application.offer.emailVerified) throw new BadRequestException('The candidate has not verified the offer email.');
    if (application.hiredUserId) throw new BadRequestException('This candidate is already an employee.');
    return application;
  }

  async markHired(companyId: string, applicationId: string, userId: string) {
    const [result] = await db.query<ResultSetHeader>(
      'UPDATE applications SET hiredUserId = ?, updatedAt = ? WHERE id = ? AND companyId = ? AND hiredUserId IS NULL',
      [userId, new Date(), applicationId, companyId],
    );
    if (!result.affectedRows) throw new BadRequestException('This candidate is already an employee.');
  }

  async saveOffer(input: {
    companyId: string;
    applicationId: string;
    openingId: string;
    candidateName: string;
    email: string;
    designation: string;
    joiningDate: string;
    location: string | null;
    employmentType: EmploymentType;
    reportingTo: string | null;
    basicSalary: number;
    hra: number;
    allowances: number;
    bonus: number;
    deductions: number;
    monthlySalary: number;
    netSalary: number;
    pdfUrl: string;
    pdfName: string;
    sentBy: string;
    sentByName: string;
    sentByRole: string;
    verificationToken: string;
  }) {
    const now = new Date();
    const [existing] = await db.query<RowDataPacket[]>('SELECT id FROM offer_letters WHERE applicationId = ? AND companyId = ? LIMIT 1', [
      input.applicationId,
      input.companyId,
    ]);
    const values = [
      input.designation,
      input.joiningDate,
      input.location,
      input.employmentType,
      input.reportingTo,
      input.basicSalary,
      input.hra,
      input.allowances,
      input.bonus,
      input.deductions,
      input.monthlySalary,
      input.netSalary,
      input.pdfUrl,
      input.pdfName,
      input.sentBy,
      input.sentByName,
      input.sentByRole,
      now,
      input.verificationToken,
      now,
    ];
    if (existing[0]) {
      await db.query(
        `UPDATE offer_letters SET designation = ?, joiningDate = ?, location = ?, employmentType = ?, reportingTo = ?,
          basicSalary = ?, hra = ?, allowances = ?, bonus = ?, deductions = ?, monthlySalary = ?, netSalary = ?,
          pdfUrl = ?, pdfName = ?, sentBy = ?, sentByName = ?, sentByRole = ?, sentAt = ?, verificationToken = ?, verifiedAt = NULL, updatedAt = ?
         WHERE id = ?`,
        [...values, existing[0].id],
      );
      return this.offer(input.companyId, String(existing[0].id));
    }
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO offer_letters
        (id, companyId, applicationId, openingId, candidateName, email, designation, joiningDate, location, employmentType, reportingTo,
         basicSalary, hra, allowances, bonus, deductions, monthlySalary, netSalary, pdfUrl, pdfName, sentBy, sentByName, sentByRole, sentAt, verificationToken, verifiedAt, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [
        id,
        input.companyId,
        input.applicationId,
        input.openingId,
        input.candidateName,
        input.email,
        input.designation,
        input.joiningDate,
        input.location,
        input.employmentType,
        input.reportingTo,
        input.basicSalary,
        input.hra,
        input.allowances,
        input.bonus,
        input.deductions,
        input.monthlySalary,
        input.netSalary,
        input.pdfUrl,
        input.pdfName,
        input.sentBy,
        input.sentByName,
        input.sentByRole,
        now,
        input.verificationToken,
        now,
        now,
      ],
    );
    return this.offer(input.companyId, id);
  }

  private async opening(companyId: string, id: string) {
    const [rows] = await db.query<OpeningRow[]>(`${OPENING_SELECT} WHERE o.id = ? AND o.companyId = ? LIMIT 1`, [id, companyId]);
    if (!rows[0]) throw new NotFoundException('Job opening not found.');
    return toOpening(rows[0]);
  }

  private async openingById(id: string) {
    const [rows] = await db.query<OpeningRow[]>(`${OPENING_SELECT} WHERE o.id = ? LIMIT 1`, [id]);
    if (!rows[0]) throw new NotFoundException('Job opening not found.');
    return toOpening(rows[0]);
  }

  private async application(companyId: string, id: string) {
    const [rows] = await db.query<ApplicationRow[]>(`${APPLICATION_SELECT} WHERE a.id = ? AND a.companyId = ? LIMIT 1`, [id, companyId]);
    if (!rows[0]) throw new NotFoundException('Application not found.');
    return this.toApplication(rows[0]);
  }

  private async toApplication(row: ApplicationRow): Promise<ApplicationRecord> {
    const [files] = await db.query<FileRow[]>(
      'SELECT id, applicationId, label, fileName, fileUrl, mimeType FROM application_files WHERE applicationId = ? ORDER BY createdAt',
      [row.id],
    );
    const mapped: ApplicationFile[] = files.map((file) => ({
      id: file.id,
      label: file.label,
      fileName: file.fileName,
      fileUrl: file.fileUrl,
      mimeType: file.mimeType,
    }));
    return {
      id: row.id,
      companyId: row.companyId,
      openingId: row.openingId,
      openingTitle: row.openingTitle,
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.email,
      phone: row.phone,
      experienceYears: row.experienceYears == null ? null : Number(row.experienceYears),
      currentCompany: row.currentCompany,
      noticePeriod: row.noticePeriod,
      coverNote: row.coverNote,
      status: row.status,
      nextStatuses: nextStatuses(row.status),
      interviewerId: row.interviewerId,
      interviewerName: row.interviewerName,
      hiredUserId: row.hiredUserId,
      offer: await this.offerForApplication(row.companyId, row.id),
      resume: mapped.find((file) => file.label === 'Resume') || null,
      documents: mapped.filter((file) => file.label !== 'Resume'),
      appliedAt: new Date(row.appliedAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  private async interviewer(companyId: string, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, role, status, companyId, TRIM(CONCAT(IFNULL(firstName, ''), ' ', IFNULL(lastName, ''))) AS name
       FROM users WHERE id = ? LIMIT 1`,
      [userId],
    );
    const person = rows[0];
    const allowed = ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE'];
    if (!person || person.companyId !== companyId || person.status !== 'Active' || !allowed.includes(String(person.role))) {
      throw new BadRequestException('Choose an active employee, HR, manager, or admin from this company to take the interview.');
    }
    return { id: String(person.id), name: String(person.name || '').trim() };
  }

  private async offer(companyId: string, id: string) {
    const [rows] = await db.query<OfferRow[]>(`${OFFER_SELECT} WHERE id = ? AND companyId = ? LIMIT 1`, [id, companyId]);
    if (!rows[0]) throw new NotFoundException('Offer letter not found.');
    return toOffer(rows[0]);
  }

  private async offerForApplication(companyId: string, applicationId: string) {
    const [rows] = await db.query<OfferRow[]>(`${OFFER_SELECT} WHERE applicationId = ? AND companyId = ? LIMIT 1`, [applicationId, companyId]);
    return rows[0] ? toOffer(rows[0]) : null;
  }
}

function toOffer(row: OfferRow): OfferRecord {
  return {
    id: row.id,
    applicationId: row.applicationId,
    openingId: row.openingId,
    candidateName: row.candidateName,
    email: row.email,
    designation: row.designation,
    joiningDate: row.joiningDate,
    location: row.location,
    employmentType: row.employmentType,
    reportingTo: row.reportingTo,
    basicSalary: money(row.basicSalary),
    hra: money(row.hra),
    allowances: money(row.allowances),
    bonus: money(row.bonus),
    deductions: money(row.deductions),
    monthlySalary: money(row.monthlySalary),
    netSalary: money(row.netSalary),
    pdfUrl: row.pdfUrl,
    pdfName: row.pdfName,
    sentByName: row.sentByName,
    sentByRole: row.sentByRole,
    sentAt: new Date(row.sentAt).toISOString(),
    emailVerified: Boolean(row.verifiedAt),
    verifiedAt: row.verifiedAt ? new Date(row.verifiedAt).toISOString() : null,
  };
}

function money(value: string | number) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function isDuplicate(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ER_DUP_ENTRY';
}
