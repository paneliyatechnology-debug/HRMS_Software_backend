import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { tap } from 'rxjs';
import { TeamChatGateway } from './chat.gateway.js';

function liveScope(url: string) {
  const path = url.split('?')[0];
  if (path.includes('/users/login') || path.includes('/users/logout') || path.includes('/users/refresh') || path.includes('/users/reset-password')) return '';
  if (path.includes('/chat/') || path.includes('/ai/')) return '';
  if (path.includes('/users')) return 'employees';
  if (path.includes('/attendance')) return 'attendance';
  if (path.includes('/leaves') || path.includes('/leave-types')) return 'leaves';
  if (path.includes('/payroll')) return 'payroll';
  if (path.includes('/departments') || path.includes('/teams')) return 'organization';
  if (path.includes('/tasks')) return 'tasks';
  if (path.includes('/notices')) return 'announcements';
  if (path.includes('/documents')) return 'documents';
  if (path.includes('/openings') || path.includes('/applications')) return 'recruitment';
  if (path.includes('/resignations')) return 'resignations';
  if (path.includes('/companies') || path.includes('/support') || path.includes('/plans') || path.includes('/premium')) return 'settings';
  return 'all';
}

@Injectable()
export class CompanyLiveInterceptor implements NestInterceptor {
  constructor(private readonly gateway: TeamChatGateway) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest();
    const method = String(request.method || '').toUpperCase();
    if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') return next.handle();
    const scope = liveScope(String(request.originalUrl || request.url || ''));
    if (!scope) return next.handle();
    return next.handle().pipe(
      tap(() => {
        const actor = request.user as { companyId?: string; role?: string } | undefined;
        const bodyCompany = request.body && typeof request.body === 'object' ? String(request.body.companyId || '') : '';
        const companyId = actor?.role === 'SUPER_ADMIN' && bodyCompany ? bodyCompany : actor?.companyId || '';
        if (companyId) this.gateway.pushCompanyData(companyId, scope);
      }),
    );
  }
}
