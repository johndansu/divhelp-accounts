import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
  UnsupportedMediaTypeException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { canStart } from '@divhelp/shared';
import { ACCESS_KEY, type Access } from './actor.js';
import { AuthService } from './auth.service.js';
import { cookieHeader, readCookie, SESSION_COOKIE, type HttpRequest } from './cookies.js';

/**
 * Runs before every route (CLAUDE.md rule 12). A route must say who may use it with @Public,
 * @SignedIn, @AwaitingCode or @Can; one that says nothing is refused, so a forgotten
 * decorator fails closed.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const access = this.reflector.getAllAndOverride<Access | undefined>(ACCESS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<HttpRequest>();

    if (access === undefined) {
      this.logger.error(
        `${context.getClass().name}.${context.getHandler().name} has no access rule.`,
      );
      throw new ForbiddenException('This is not available.');
    }
    // A plain HTML form from another site cannot send JSON, so every change must be JSON.
    // The SameSite cookies already stop this; this is the second lock.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !sendsJson(request)) {
      throw new UnsupportedMediaTypeException('Send the request as JSON.');
    }
    if (access.kind === 'public') return true;

    const token = readCookie(cookieHeader(request), SESSION_COOKIE);
    const found = token ? await this.auth.findSession(token) : null;
    if (found === null) throw new UnauthorizedException('Sign in to continue.');

    if (access.kind === 'awaiting_code') {
      if (found.stage !== 'awaiting_code')
        throw new ForbiddenException('You are already signed in.');
    } else if (found.stage !== 'active') {
      throw new UnauthorizedException(
        'Enter the code from your authenticator app to finish signing in.',
      );
    }
    request.actor = found.actor;

    if (
      access.kind === 'can' &&
      !access.actions.some((action) => canStart(found.actor.role, action))
    ) {
      throw new ForbiddenException('Your role cannot do this.');
    }
    return true;
  }
}

function sendsJson(request: HttpRequest): boolean {
  const type = request.headers['content-type'];
  return typeof type === 'string' && type.toLowerCase().startsWith('application/json');
}
