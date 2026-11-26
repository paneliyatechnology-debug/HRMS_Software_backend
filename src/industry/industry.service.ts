import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import { INDUSTRIES, MODULE_CATALOG, type IndustryModule } from './industry.model.js';

export interface IndustryRecord {
  code: string;
  name: string;
  status: 'Active' | 'Inactive';
  layout: string;
  modules: IndustryModule[];
  createdAt: string;
  updatedAt: string;
}

interface IndustryRow extends RowDataPacket {
  code: string;
  name: string;
  modules: string;
  status: 'Active' | 'Inactive';
  createdAt: Date;
  updatedAt: Date;
}

const toIndustry = (row: IndustryRow): IndustryRecord => ({
  code: row.code,
  name: row.name,
  status: row.status,
  layout: row.code,
  modules: parseModules(row.modules),
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

export function parseModules(value: unknown): IndustryModule[] {
  const parsed = typeof value === 'string' ? safeJson(value) : value;
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const key = String((item as { key?: unknown }).key || '').trim();
    const known = MODULE_CATALOG.find((module) => module.key === key);
    return known ? [known] : [];
  });
}

export async function ensureIndustries() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS industries (
      code VARCHAR(40) NOT NULL,
      name VARCHAR(120) NOT NULL,
      modules TEXT NOT NULL,
      status ENUM('Active','Inactive') NOT NULL DEFAULT 'Active',
      createdAt DATETIME NOT NULL,
      updatedAt DATETIME NOT NULL,
      PRIMARY KEY (code)
    )
  `);
  for (const column of [
    "ADD COLUMN status ENUM('Active','Inactive') NOT NULL DEFAULT 'Active' AFTER modules",
    'ADD COLUMN updatedAt DATETIME NULL AFTER createdAt',
  ]) {
    try {
      await db.query(`ALTER TABLE industries ${column}`);
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
  }
  await db.query('UPDATE industries SET updatedAt = createdAt WHERE updatedAt IS NULL');
  const now = new Date();
  for (const industry of INDUSTRIES) {
    const modules = JSON.stringify(industry.modules);
    await db.query(
      `INSERT INTO industries (code, name, modules, status, createdAt, updatedAt)
       VALUES (?, ?, ?, 'Active', ?, ?)
       ON DUPLICATE KEY UPDATE code = code`,
      [industry.code, industry.name, modules, now, now],
    );
    await db.query(
      `UPDATE industries
       SET modules = ?, updatedAt = ?
       WHERE code = ? AND (modules IS NULL OR modules = '' OR modules = '[]')`,
      [modules, now, industry.code],
    );
  }
  const it = INDUSTRIES.find((industry) => industry.code === 'CORPORATE_IT');
  if (it) {
    const names = [it.code, it.name, ...it.labels].map((label) => label.toLowerCase());
    await db.query(
      `UPDATE companies
       SET industryId = ?
       WHERE (industryId IS NULL OR industryId = '')
         AND LOWER(TRIM(IFNULL(industrySector, ''))) IN (${names.map(() => '?').join(', ')})`,
      [it.code, ...names],
    );
  }
}

export async function listIndustries(includeInactive: boolean) {
  const [rows] = await db.query<IndustryRow[]>(
    `SELECT code, name, modules, status, createdAt, updatedAt FROM industries ${includeInactive ? '' : "WHERE status = 'Active'"} ORDER BY name`,
  );
  const data = rows.map(toIndustry);
  if (includeInactive) return { catalog: MODULE_CATALOG, data };
  return { data: data.map(({ modules, ...industry }) => industry) };
}

export async function createIndustry(input: { name: string; code: string; modules: IndustryModule[] }): Promise<IndustryRecord> {
  const existing = await findIndustry(input.code);
  if (existing) throw new ConflictException('This industry already exists.');
  const now = new Date();
  await db.query(
    'INSERT INTO industries (code, name, modules, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
    [input.code, input.name, JSON.stringify(input.modules), 'Active', now, now],
  );
  return requireIndustry(input.code);
}

export async function updateIndustry(
  code: string,
  input: { name: string; status: 'Active' | 'Inactive'; modules: IndustryModule[] },
): Promise<IndustryRecord> {
  await requireIndustry(code);
  await db.query('UPDATE industries SET name = ?, status = ?, modules = ?, updatedAt = ? WHERE code = ?', [
    input.name,
    input.status,
    JSON.stringify(input.modules),
    new Date(),
    code,
  ]);
  await db.query('UPDATE companies SET industrySector = ? WHERE industryId = ?', [input.name, code]);
  return requireIndustry(code);
}

export async function requireActiveIndustry(value: string) {
  const text = value.trim().toLowerCase();
  const [rows] = await db.query<IndustryRow[]>(
    `SELECT code, name, modules, status, createdAt, updatedAt
     FROM industries
     WHERE status = 'Active' AND (LOWER(code) = ? OR LOWER(name) = ?)
     LIMIT 1`,
    [text, text],
  );
  if (!rows[0]) throw new BadRequestException('Select an active industry.');
  return toIndustry(rows[0]);
}

async function requireIndustry(code: string) {
  const found = await findIndustry(code);
  if (!found) throw new NotFoundException('Industry not found.');
  return found;
}

async function findIndustry(code: string) {
  const [rows] = await db.query<IndustryRow[]>(
    'SELECT code, name, modules, status, createdAt, updatedAt FROM industries WHERE code = ? LIMIT 1',
    [code],
  );
  return rows[0] ? toIndustry(rows[0]) : null;
}

function safeJson(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    return [];
  }
}
