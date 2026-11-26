import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import { assertIndustryAction } from '../industry/industry.access.js';
import { assertAccess, hasPermission } from '../permission/permission.model.js';
import type { UserRecord } from '../user/user.model.js';

export function actorOf(request: Request) {
  return (request as Request & { user: UserRecord }).user;
}

export async function companyFor(actor: UserRecord, mode: 'view' | 'manage' = 'manage') {
  if (mode === 'view') assertAccess(actor.role, 'recruitment.manage', 'recruitment.view');
  else assertAccess(actor.role, 'recruitment.manage');
  await assertIndustryAction(actor, 'recruitment', mode === 'view' && !hasPermission(actor.role, 'recruitment.manage') ? 'view' : 'manage');
  if (!actor.companyId) throw new BadRequestException('Your account is not linked to a company.');
  return actor.companyId;
}
