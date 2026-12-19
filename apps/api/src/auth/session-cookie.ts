import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { Env } from '../config/env.validation.js';

/**
 * The session cookie: HttpOnly, SameSite=Lax, path `/`, no Domain. With
 * `COOKIE_SECURE` it is also Secure and gets the `__Host-` prefix, which makes
 * browsers refuse a copy set by a sibling subdomain.
 */
@Injectable()
export class SessionCookie {
  constructor(private readonly config: ConfigService<Env, true>) {}

  get secure() {
    return this.config.get('COOKIE_SECURE', { infer: true });
  }

  get name() {
    return this.secure ? '__Host-sid' : 'sid';
  }

  read(request: Request): string | undefined {
    const header = request.headers.cookie;
    if (!header) return undefined;

    for (const part of header.split(';')) {
      const index = part.indexOf('=');
      if (index > 0 && part.slice(0, index).trim() === this.name) {
        return part.slice(index + 1).trim();
      }
    }
    return undefined;
  }

  set(response: Response, token: string) {
    // No maxAge: a browser-session cookie. Expiry is enforced on the server.
    response.cookie(this.name, token, this.options());
  }

  clear(response: Response) {
    response.clearCookie(this.name, this.options());
  }

  private options() {
    return {
      httpOnly: true,
      secure: this.secure,
      sameSite: 'lax' as const,
      path: '/',
    };
  }
}
