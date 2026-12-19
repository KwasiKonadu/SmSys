import { StandardSchemaValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import type { Env } from './config/env.validation.js';

/** Settings shared by the real server and the tests. */
export function configureApp(app: NestExpressApplication) {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  app.disable('x-powered-by');
  // Forwarded headers are believed only from these addresses, which must be the
  // servers that connect to the API directly. Empty: never believed, and the
  // client address is the connection's own. `X-Real-IP` and `Forwarded` are
  // never read.
  const trusted = config.get('TRUST_PROXY', { infer: true });
  app.set('trust proxy', trusted.length > 0 ? trusted : false);
  app.use((_request: unknown, response: { setHeader(name: string, value: string): void }, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  // Registration documents arrive as the file's own bytes. Only these content
  // types are read as raw bodies; the upload service checks the bytes again.
  // Import files are sent as plain bytes: what they are is decided from their content.
  app.useBodyParser('raw', {
    type: ['application/pdf', 'image/png', 'image/jpeg', 'application/octet-stream'],
    limit: Math.max(6 * 1024 * 1024, config.get('IMPORT_MAX_BYTES', { infer: true }) + 1024),
  });
  // Validates `@Body({ schema })` and similar against their Zod schemas.
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.enableShutdownHooks();
  return app;
}
