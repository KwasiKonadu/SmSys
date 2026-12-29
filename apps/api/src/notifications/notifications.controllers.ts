import type { Request } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, NotFoundException, Param, Post, Query, UnauthorizedException, HttpException, HttpStatus, Req } from '@nestjs/common';
import { normalizeClientAddress } from '../auth/client-address.js';
import { RateWindow } from '../common/rate-window.js';
import { ConfigService } from '@nestjs/config';
import { Authenticated, CurrentAuth, CurrentSchool, ExternalCallback, Public, RequireSchoolPermission } from '../access/access.decorators.js';
import { NotificationPermissions as P } from '../access/permissions/index.js';
import type { SchoolContext } from '../access/school-context.js';
import type { AccessRequest } from '../common/request.types.js';
import type { Env } from '../config/env.validation.js';
import { NotificationAdminService } from './admin.service.js';
import { ContactsService } from './contacts.service.js';
import { InboxService } from './inbox.service.js';
import { activityQuery, inboxQuery, idParams, ownParams, readAllSchema, smsReplySchema, subscriptionSchema, tokenBody, tokenParams, type ActivityQuery } from './schemas.js';

type Auth = NonNullable<AccessRequest['auth']>;

@Controller('schools/:schoolId/notifications')
export class NotificationAdminController {
  constructor(private readonly admin: NotificationAdminService) {}

  @RequireSchoolPermission(P.HISTORY_READ) @Get('activity')
  activity(@CurrentSchool() s: SchoolContext, @Query({ schema: activityQuery }) q: ActivityQuery) { return this.admin.activity(s.schoolId, q); }
  @RequireSchoolPermission(P.HISTORY_READ) @Get('stats')
  stats(@CurrentSchool() s: SchoolContext) { return this.admin.stats(s.schoolId); }
  @RequireSchoolPermission(P.HISTORY_READ) @Get('deliveries/:id')
  delivery(@CurrentSchool() s: SchoolContext, @Param({ schema: idParams }) p: { id: string }) { return this.admin.delivery(s, p.id); }
  @RequireSchoolPermission(P.RETRY) @HttpCode(200) @Post('deliveries/:id/retry')
  retry(@CurrentSchool() s: SchoolContext, @Param({ schema: idParams }) p: { id: string }) { return this.admin.retry(s, p.id); }
  @RequireSchoolPermission(P.RETRY) @HttpCode(200) @Post('deliveries/:id/cancel')
  cancel(@CurrentSchool() s: SchoolContext, @Param({ schema: idParams }) p: { id: string }) { return this.admin.cancel(s, p.id); }
}

/** A person's own notifications. Every route acts only on the signed-in user's rows. */
@Controller('me/notifications')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Authenticated() @Get()
  list(@CurrentAuth() a: Auth, @Query({ schema: inboxQuery }) q: { page: number; pageSize: number; unread?: 'true' | 'false'; schoolId?: string; topic?: 'procurement' }) { return this.inbox.list(a.user.id, q); }
  @Authenticated() @Get('unread-count')
  unread(@CurrentAuth() a: Auth) { return this.inbox.unreadCount(a.user.id); }
  @Authenticated() @HttpCode(200) @Post('read-all')
  readAll(@CurrentAuth() a: Auth, @Body({ schema: readAllSchema }) body: { ids?: string[]; schoolId?: string }) { return this.inbox.markAll(a.user.id, body); }
  @Authenticated() @HttpCode(200) @Post(':id/read')
  read(@CurrentAuth() a: Auth, @Param({ schema: ownParams }) p: { id: string }) { return this.inbox.markRead(a.user.id, p.id); }
  @Authenticated() @Get('push-subscriptions')
  subscriptions(@CurrentAuth() a: Auth) { return this.inbox.subscriptions(a.user.id); }
  @Authenticated() @Post('push-subscriptions')
  subscribe(@CurrentAuth() a: Auth, @Body({ schema: subscriptionSchema }) body: Parameters<InboxService['subscribe']>[1]) { return this.inbox.subscribe(a.user.id, body); }
  /** Declared last among the reads, so the fixed paths above are not taken for ids. */
  @Authenticated() @Get(':id')
  one(@CurrentAuth() a: Auth, @Param({ schema: ownParams }) p: { id: string }) { return this.inbox.one(a.user.id, p.id); }
  @Authenticated() @Delete('push-subscriptions/:id')
  unsubscribe(@CurrentAuth() a: Auth, @Param({ schema: ownParams }) p: { id: string }) { return this.inbox.unsubscribe(a.user.id, p.id); }
}

const tooMany = () => new HttpException({ statusCode: 429, message: 'Too many requests. Try again in a minute.' }, HttpStatus.TOO_MANY_REQUESTS);

/** Reached from a link in an email, without signing in. The token is the only authority and only turns email off. */
@Controller('unsubscribe')
export class UnsubscribeController {
  private readonly requests = new RateWindow();

  constructor(
    private readonly contacts: ContactsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Anyone can reach these, so each client address gets a bounded number of tries a minute. */
  private limit(request: Request) {
    if (this.requests.add(normalizeClientAddress(request.ip)) > this.config.get('PUBLIC_REQUESTS_PER_MINUTE', { infer: true })) throw tooMany();
  }

  @Public() @Get(':token')
  describe(@Req() request: Request, @Param({ schema: tokenParams }) p: { token: string }) {
    this.limit(request);
    return this.contacts.describeLink(p.token);
  }
  @Public() @HttpCode(200) @Post()
  confirm(@Req() request: Request, @Body({ schema: tokenBody }) body: { token: string }) {
    this.limit(request);
    return this.contacts.unsubscribe(body.token);
  }
  /** RFC 8058: the mail provider posts here, so there is no browser origin to check. */
  @Public() @ExternalCallback() @HttpCode(200) @Post('one-click')
  oneClick(@Req() request: Request, @Query({ schema: tokenParams }) q: { token: string }) {
    this.limit(request);
    return this.contacts.unsubscribe(q.token);
  }
}

/** Replies received by the SMS gateway, authenticated by a shared secret. Absent unless the secret is set. */
@Controller('webhooks/sms')
export class SmsReplyController {
  /** Wrong secrets only: a gateway with the right one is never slowed. */
  private readonly failures = new RateWindow();

  constructor(
    private readonly contacts: ContactsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Public() @ExternalCallback() @HttpCode(200) @Post()
  reply(@Req() request: Request, @Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
    const secret = this.config.get('SMS_INBOUND_SECRET', { infer: true });
    if (!secret) throw new NotFoundException();
    const address = normalizeClientAddress(request.ip);
    const limit = this.config.get('PUBLIC_REQUESTS_PER_MINUTE', { infer: true });
    const digest = (value: string) => createHash('sha256').update(value).digest();
    if (!timingSafeEqual(digest(authorization ?? ''), digest(`Bearer ${secret}`))) {
      if (this.failures.add(address) > limit) throw tooMany();
      throw new UnauthorizedException();
    }
    const parsed = smsReplySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('from and text are required');
    return this.contacts.reply(parsed.data);
  }
}
