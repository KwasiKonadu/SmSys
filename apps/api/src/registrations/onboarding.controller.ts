import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Authenticated, CurrentAuth, Public } from '../access/access.decorators.js';
import { normalizeClientAddress } from '../auth/client-address.js';
import type { AuthContext } from '../common/request.types.js';
import { AccountsService } from './accounts.service.js';
import { InvitationsService } from './invitations.service.js';
import { activateInvitationSchema, invitationTokenSchema, signUpSchema } from './registration-schemas.js';

/** Accounts for registrants, and taking up an invitation to administer a school. */
@Controller()
export class OnboardingController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly invitations: InvitationsService,
  ) {}

  /** Creates an account with no roles. The client then signs in as usual. */
  @Public()
  @Post('onboarding/accounts')
  async signUp(@Body({ schema: signUpSchema }) body: { fullName: string; email: string; password: string }, @Req() request: Request) {
    const user = await this.accounts.signUp(body, normalizeClientAddress(request.ip));
    return { user };
  }

  @Public()
  @Post('invitations/inspect')
  @HttpCode(200)
  inspect(@Body({ schema: invitationTokenSchema }) body: { token: string }) {
    return this.invitations.inspect(body.token);
  }

  /** For an invitee without an account: sets the password and takes up the school. */
  @Public()
  @Post('invitations/activate')
  activate(@Body({ schema: activateInvitationSchema }) body: { token: string; password: string }) {
    return this.invitations.activate(body.token, body.password);
  }

  /** For an invitee who is signed in with the invited account. */
  @Authenticated()
  @Post('invitations/accept')
  @HttpCode(200)
  accept(@CurrentAuth() auth: AuthContext, @Body({ schema: invitationTokenSchema }) body: { token: string }) {
    return this.invitations.accept(body.token, auth.user);
  }
}
