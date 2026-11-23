import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import { assertAccess } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';

export function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

export function companyFor(actor: UserRecord) {
  assertAccess(actor.role, 'recruitment.manage');
  if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
  return actor.companyId;
}
