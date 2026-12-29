import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { z } from 'zod';
import { SessionCookie } from '../auth/session-cookie.js';
import { csrfTokensMatch, SessionService } from '../auth/session.service.js';
import type { AccessRequest } from '../common/request.types.js';
import { type Env, parseOrigins } from '../config/env.validation.js';
import { isUsableSlug } from '../schools/slug.js';
import { ACCESS_REQUIREMENT, type AccessRequirement, EXTERNAL_CALLBACK } from './access.decorators.js';
import { AuthorizationService } from './authorization.service.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

abstract class RequirementGuard {
  constructor(protected readonly reflector: Reflector) {}

  protected requirementOf(context: ExecutionContext) {
    return this.reflector.getAllAndOverride<AccessRequirement | undefined>(ACCESS_REQUIREMENT, [
      context.getHandler(),
      context.getClass(),
    ]);
  }

  protected request(context: ExecutionContext) {
    return context.switchToHttp().getRequest<AccessRequest>();
  }
}

/**
 * Guard 1 of 4. Denies routes with no access declaration, and resolves the
 * session. Public routes still get `request.auth` when a valid session exists.
 */
@Injectable()
export class SessionAuthGuard extends RequirementGuard implements CanActivate {
  private readonly logger = new Logger('Access');

  constructor(
    reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly cookie: SessionCookie,
  ) {
    super(reflector);
  }

  async canActivate(context: ExecutionContext) {
    const requirement = this.requirementOf(context);
    if (!requirement) {
      this.logger.error(
        `${context.getClass().name}.${context.getHandler().name} declares no access requirement; denying`,
      );
      throw new ForbiddenException();
    }
    if (requirement.kind === 'public') return true;

    const request = this.request(context);
    const token = this.cookie.read(request);
    const auth = token ? await this.sessions.authenticate(token) : null;
    if (!auth) throw new UnauthorizedException();

    request.auth = auth;
    return true;
  }
}

/**
 * Guard 2 of 4. Cross-site request forgery protection for cookie sessions.
 * State-changing requests must come from an allowed origin and, once signed
 * in, carry the session's CSRF token in `X-CSRF-Token`.
 */
@Injectable()
export class CsrfGuard extends RequirementGuard implements CanActivate {
  private readonly origins: Set<string>;

  constructor(reflector: Reflector, config: ConfigService<Env, true>) {
    super(reflector);
    this.origins = new Set(parseOrigins(config.get('WEB_ORIGIN', { infer: true })));
  }

  canActivate(context: ExecutionContext) {
    const request = this.request(context);
    if (SAFE_METHODS.has(request.method)) return true;
    if (this.requirementOf(context)?.kind === 'public' && this.reflector.get<boolean>(EXTERNAL_CALLBACK, context.getHandler())) return true;

    const origin = request.headers.origin;
    if (!origin || !this.origins.has(origin)) {
      throw new ForbiddenException('Request origin not allowed');
    }

    // Public routes (login) have no session to bind a token to; the origin
    // check above is their protection.
    if (this.requirementOf(context)?.kind === 'public') return true;

    const provided = request.headers['x-csrf-token'];
    if (!request.auth || !csrfTokensMatch(request.auth.csrfToken, typeof provided === 'string' ? provided : undefined)) {
      throw new ForbiddenException('Invalid CSRF token');
    }
    return true;
  }
}

const uuid = z.uuid();

/**
 * Guard 3 of 4. For school routes, establishes the school context from the
 * `:schoolId` path parameter, but only for a user with an ACTIVE membership.
 * A school the user does not belong to looks exactly like one that does not
 * exist.
 */
@Injectable()
export class SchoolContextGuard extends RequirementGuard implements CanActivate {
  private readonly logger = new Logger('Access');

  constructor(
    reflector: Reflector,
    private readonly authorization: AuthorizationService,
  ) {
    super(reflector);
  }

  async canActivate(context: ExecutionContext) {
    if (this.requirementOf(context)?.kind !== 'school') return true;

    const request = this.request(context);
    const schoolId: unknown = request.params.schoolId;
    if (!request.auth) throw new UnauthorizedException();
    if (schoolId === undefined) {
      this.logger.error('A school permission is required on a route without :schoolId; denying');
      throw new ForbiddenException();
    }

    // The web app addresses schools by slug; either names the same school, and membership is checked the same way.
    let parsed = uuid.safeParse(schoolId);
    if (!parsed.success && typeof schoolId === 'string' && isUsableSlug(schoolId)) {
      parsed = uuid.safeParse(await this.authorization.schoolIdForSlug(schoolId));
      // Handlers that read the parameter see the ID.
      if (parsed.success) request.params.schoolId = parsed.data;
    }
    const school = parsed.success
      ? await this.authorization.resolveSchoolContext(request.auth.user.id, parsed.data)
      : null;
    if (!school) {
      // A member knows the school exists, so say what stands between them and it.
      if (parsed.success && (await this.authorization.awaitsVerification(request.auth.user.id, parsed.data))) {
        throw new ForbiddenException({ statusCode: 403, message: 'Verify your email address to open this school', code: 'EMAIL_NOT_VERIFIED' });
      }
      throw new NotFoundException('School not found');
    }
    // Members can know their school exists, so say why it is closed to them.
    if (school.schoolStatus === 'SUSPENDED') {
      throw new ForbiddenException({
        statusCode: 403,
        message: 'This school is suspended',
        code: 'SCHOOL_SUSPENDED',
      });
    }

    request.schoolContext = school;
    return true;
  }
}

/** Guard 4 of 4. Checks the permission the route declares. */
@Injectable()
export class PermissionGuard extends RequirementGuard implements CanActivate {
  constructor(
    reflector: Reflector,
    private readonly authorization: AuthorizationService,
  ) {
    super(reflector);
  }

  async canActivate(context: ExecutionContext) {
    const requirement = this.requirementOf(context);
    if (requirement?.kind !== 'platform' && requirement?.kind !== 'school') return true;

    const request = this.request(context);
    let allowed = false;

    if (requirement.kind === 'platform' && request.auth) {
      allowed = await this.authorization.hasPlatformPermission(
        request.auth.user.id,
        requirement.permission,
      );
    } else if (requirement.kind === 'school' && request.schoolContext) {
      const held = await this.authorization.getSchoolPermissions(request.schoolContext);
      allowed = [requirement.permission, ...(requirement.or ?? [])].some((p) => held.has(p));
    }

    if (!allowed) throw new ForbiddenException();
    return true;
  }
}
