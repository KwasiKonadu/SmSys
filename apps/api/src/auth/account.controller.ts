import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Authenticated, CurrentAuth, Public } from '../access/access.decorators.js';
import type { AuthContext } from '../common/request.types.js';
import { AccountService } from './account.service.js';
import { normalizeClientAddress } from './client-address.js';
import { PASSWORD_MAX_LENGTH } from './password.service.js';

const email = z.string().trim().max(254).pipe(z.email('Enter a valid email address'));
const token = z.string().min(20).max(200);
const password = z.string().min(1).max(PASSWORD_MAX_LENGTH * 4);

/** Recovering and proving control of one's own account. */
@Controller()
export class AccountController {
  constructor(private readonly accounts: AccountService) {}

  @Public()
  @Post('auth/password/forgot')
  @HttpCode(200)
  forgot(@Body({ schema: z.object({ email, school: z.string().trim().min(1).max(100).optional() }) }) body: { email: string; school?: string }, @Req() request: Request) {
    return this.accounts.requestPasswordReset(body.email, normalizeClientAddress(request.ip), body.school);
  }

  @Public()
  @Post('auth/password/reset')
  @HttpCode(200)
  reset(@Body({ schema: z.object({ token, password }) }) body: { token: string; password: string }, @Req() request: Request) {
    return this.accounts.resetPassword(body.token, body.password, normalizeClientAddress(request.ip));
  }

  @Authenticated()
  @Post('account/verification')
  @HttpCode(200)
  requestVerification(@CurrentAuth() auth: AuthContext) {
    return this.accounts.requestVerification(auth.user.id);
  }

  @Authenticated()
  @Post('account/verify-email')
  @HttpCode(204)
  verify(@CurrentAuth() auth: AuthContext, @Body({ schema: z.object({ token }) }) body: { token: string }, @Req() request: Request) {
    return this.accounts.verifyEmail(auth.user.id, body.token, normalizeClientAddress(request.ip));
  }

  @Authenticated()
  @Post('account/email')
  @HttpCode(204)
  changeEmail(@CurrentAuth() auth: AuthContext, @Body({ schema: z.object({ email, password }) }) body: { email: string; password: string }, @Req() request: Request) {
    return this.accounts.changeEmail(auth, body.email, body.password, normalizeClientAddress(request.ip));
  }
}
