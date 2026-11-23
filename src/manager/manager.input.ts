import { BadRequestException } from '@nestjs/common';
import { TASK_PRIORITIES, TASK_STATUSES, type TaskPriority, type TaskStatus } from './manager.model.js';

export function readName(value: unknown, field: string) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw new BadRequestException(`${field} must be 2 to 80 characters.`);
  return name;
}

export function readTitle(value: unknown) {
  const title = String(value || '').trim().replace(/\s+/g, ' ');
  if (title.length < 2 || title.length > 120) throw new BadRequestException('title must be 2 to 120 characters.');
  return title;
}

export function readId(value: unknown, field: string) {
  const id = String(value || '').trim();
  if (!id) throw new BadRequestException(`${field} is required.`);
  return id;
}

export function readDescription(value: unknown) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  if (text.length > 500) throw new BadRequestException('description must be 500 characters or less.');
  return text || null;
}

export function readPriority(value: unknown, fallback: TaskPriority = 'Medium') {
  const text = String(value || '').trim();
  if (!text) return fallback;
  const match = TASK_PRIORITIES.find((priority) => priority.toLowerCase() === text.toLowerCase());
  if (!match) throw new BadRequestException('priority must be Low, Medium, or High.');
  return match;
}

export function readStatus(value: unknown, fallback?: TaskStatus) {
  const text = String(value || '').trim();
  if (!text && fallback) return fallback;
  const match = TASK_STATUSES.find((status) => status.toLowerCase() === text.toLowerCase());
  if (!match) throw new BadRequestException('status must be Pending, In Progress, or Done.');
  return match;
}

export function readDate(value: unknown, field: string, required = false) {
  if (value == null || value === '') {
    if (required) throw new BadRequestException(`${field} is required.`);
    return null;
  }
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new BadRequestException(`${field} must be YYYY-MM-DD.`);
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new BadRequestException(`${field} must be a real date.`);
  }
  return text;
}

export function assertDateOrder(startDate: string, dueDate: string) {
  if (dueDate < startDate) throw new BadRequestException('dueDate must be on or after startDate.');
}
