import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  Authenticated,
  CurrentAuth,
  Public,
} from '../access/access.decorators.js';
import { AuthorizationService } from '../access/authorization.service.js';
import type { AuthContext } from '../common/request.types.js';
import { type LoginBody, loginSchema } from './auth.schemas.js';
import { AuthService, type ClientMeta } from './auth.service.js';
import { TooManyAttemptsException } from './login-protection.service.js';
import { SessionCookie } from './session-cookie.js';

const metaOf = (request: Request): ClientMeta => ({
  ipAddress: request.ip,
  userAgent: request.headers['user-agent'],
});

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly cookie: SessionCookie,
    private readonly authorization: AuthorizationService,
  ) {}

  /** Signs in. Responds with the user and the CSRF token for later requests. */
  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body({ schema: loginSchema }) body: LoginBody,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { user, token, csrfToken } = await this.auth
      .login(body, metaOf(request), this.cookie.read(request))
      .catch((error: unknown) => {
        if (error instanceof TooManyAttemptsException) {
          response.setHeader('Retry-After', String(error.retryAfterSeconds));
        }
        throw error;
      });
    this.cookie.set(response, token);
    return { user, csrfToken };
  }

  @Authenticated()
  @Post('logout')
  @HttpCode(204)
  async logout(
    @CurrentAuth() auth: AuthContext,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.auth.logout(auth.user.id, auth.sessionId, metaOf(request));
    this.cookie.clear(response);
  }

  @Authenticated()
  @Get('me')
  me(@CurrentAuth() auth: AuthContext) {
    return { user: auth.user, csrfToken: auth.csrfToken };
  }

  /** The user's platform access and active school memberships. */
  @Authenticated()
  @Get('me/access')
  access(@CurrentAuth() auth: AuthContext) {
    return this.authorization.getAccessSummary(auth.user.id);
  }
}
