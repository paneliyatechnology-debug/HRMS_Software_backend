import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PremiumService } from '../premium/premium.service.js';
import type { UserRecord } from './user.model.js';
import { UserService } from './user.service.js';
import { ACCESS_COOKIE, readAccessToken, REFRESH_COOKIE, setAuthCookies } from './user.token.js';

const BLOCKED_ROLES = new Set(['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']);

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly users: UserService,
    private readonly premium: PremiumService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    const response = context.switchToHttp().getResponse();
    const access = readAccessToken(request.cookies?.[ACCESS_COOKIE]);
    if (access) {
      try {
        request.user = await this.users.findOne(access.sub);
      } catch (error) {
        if (error instanceof NotFoundException) throw new UnauthorizedException('Login required.');
        throw error;
      }
    } else {
      const refreshToken = request.cookies?.[REFRESH_COOKIE];
      if (!refreshToken) throw new UnauthorizedException('Login required.');
      const renewed = await this.users.refresh(refreshToken);
      setAuthCookies(response, renewed.accessToken);
      request.user = renewed.user;
    }
    await this.assertPlan(request.user, request.originalUrl || request.url || '');
    return true;
  }

  private async assertPlan(user: UserRecord, url: string) {
    if (!BLOCKED_ROLES.has(user.role) || openForPurchase(url)) return;
    const message = await this.premium.blockMessage(user.companyId);
    if (message) throw new ForbiddenException(message);
  }
}

function openForPurchase(url: string) {
  const path = url.split('?')[0].replace(/\/+$/, '');
  const bare = path.startsWith('/api') ? path.slice(4) || '/' : path;
  return (
    bare === '/premium' ||
    bare === '/premium/plans' ||
    bare === '/premium/checkout' ||
    bare === '/premium/verify' ||
    bare === '/premium/orders' ||
    bare === '/users/profile' ||
    bare === '/users/logout' ||
    bare === '/users/refresh'
  );
}
