import {
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import type { AccessRequest } from '../common/request.types.js';
import type { PlatformPermissionKey, SchoolPermissionKey } from './permission-catalog.js';

export const ACCESS_REQUIREMENT = 'access:requirement';

export type AccessRequirement =
  | { kind: 'public' }
  | { kind: 'authenticated' }
  | { kind: 'platform'; permission: PlatformPermissionKey }
  | { kind: 'school'; permission: SchoolPermissionKey; or?: SchoolPermissionKey[] };

const require_ = (requirement: AccessRequirement) =>
  SetMetadata(ACCESS_REQUIREMENT, requirement);

/**
 * Every route must declare one of the four decorators below. A route that
 * declares none is denied, so forgetting one fails closed.
 */

export const EXTERNAL_CALLBACK = 'access:external-callback';

/**
 * A public route called by another system rather than a browser, so it sends no Origin. Only for routes that carry
 * their own secret or token.
 */
export const ExternalCallback = () => SetMetadata(EXTERNAL_CALLBACK, true);

/** No sign-in needed. */
export const Public = () => require_({ kind: 'public' });

/** Any signed-in user. No platform or school permission is checked. */
export const Authenticated = () => require_({ kind: 'authenticated' });

/** A platform permission, held through a platform role. */
export const RequirePlatformPermission = (permission: PlatformPermissionKey) =>
  require_({ kind: 'platform', permission });

/**
 * A permission within the school named by the `:schoolId` path parameter. The
 * user needs an ACTIVE membership there and a role granting the permission.
 */
export const RequireSchoolPermission = (permission: SchoolPermissionKey) =>
  require_({ kind: 'school', permission });

/**
 * As above, where any one of several permissions is enough. What each of them then shows is for the handler to
 * decide.
 */
export const RequireAnySchoolPermission = (permission: SchoolPermissionKey, ...or: SchoolPermissionKey[]) =>
  require_({ kind: 'school', permission, or });

export const CurrentAuth = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { auth } = context.switchToHttp().getRequest<AccessRequest>();
  if (!auth) throw new Error('CurrentAuth used on a route without authentication');
  return auth;
});

/** The verified school context. Only available on school-permission routes. */
export const CurrentSchool = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { schoolContext } = context.switchToHttp().getRequest<AccessRequest>();
  if (!schoolContext) throw new Error('CurrentSchool used on a route without school context');
  return schoolContext;
});
