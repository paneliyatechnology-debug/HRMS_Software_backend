import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PremiumService } from '../premium/premium.service.js';
import type { UserRecord } from './user.model.js';
import { UserService } from './user.service.js';
import { ACCESS_COOKIE, readAccessToken, REFRESH_COOKIE, setAuthCookies } from './user.token.js';

const BLOCKED_ROLES = new Set(['ADMIN', 'HR', 'MANAGER', 'SUPERVISOR', 'EMPLOYEE']);

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly users: UserService,
    private readonly premium: PremiumService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    const response = context.switchToHttp().getResponse();
    const bearer = String(request.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const access = readAccessToken(request.cookies?.[ACCESS_COOKIE] || bearer || undefined);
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
      let renewed;
      try {
        renewed = await this.users.refresh(refreshToken);
      } catch (error) {
        if (error instanceof NotFoundException) throw new UnauthorizedException('Login required.');
        throw error;
      }
      setAuthCookies(response, renewed.accessToken);
      request.user = renewed.user;
    }
    await this.assertPlan(request.user, request.originalUrl || request.url || '');
    if (request.user.status !== 'Active' || request.user.deletedAt) {
      throw new UnauthorizedException('Your account is inactive.');
    }
    return true;
  }

  private async assertPlan(user: UserRecord, url: string) {
    if (!BLOCKED_ROLES.has(user.role) || openForPurchase(url)) return;
    const message = await this.premium.blockMessage(user.companyId);
    if (message) throw new ForbiddenException(message);
    const feature = requiredFeatureForUrl(url);
    if (feature) {
      const featureBlocked = await this.premium.featureBlockMessage(user.companyId, feature);
      if (featureBlocked) throw new ForbiddenException(featureBlocked);
    }
  }
}

function requiredFeatureForUrl(url: string) {
  const path = url.split('?')[0].replace(/\/+$/, '');
  const bare = path.startsWith('/api') ? path.slice(4) || '/' : path;
  if (bare.startsWith('/payroll')) return 'payroll' as const;
  if (bare.startsWith('/openings') || bare.startsWith('/applications')) return 'recruitment' as const;
  if (bare === '/companies/geofence') return 'geofence' as const;
  return null;
}

function openForPurchase(url: string) {
  const path = url.split('?')[0].replace(/\/+$/, '');
  const bare = path.startsWith('/api') ? path.slice(4) || '/' : path;
  return (
    bare === '/premium' ||
    bare === '/premium/features' ||
    bare === '/premium/plans' ||
    bare === '/premium/checkout' ||
    bare === '/premium/verify' ||
    bare === '/premium/orders' ||
    bare === '/users/profile' ||
    bare === '/users/logout' ||
    bare === '/users/refresh'
  );
}
