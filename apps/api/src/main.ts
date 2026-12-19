import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import { configureApp } from './configure-app.js';
import type { Env } from './config/env.validation.js';

async function bootstrap() {
  const app = configureApp(await NestFactory.create<NestExpressApplication>(AppModule));

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const host = config.get('HOST', { infer: true });
  const port = config.get('PORT', { infer: true });
  await app.listen(port, host);

  const trusted = config.get('TRUST_PROXY', { infer: true });
  new Logger('Bootstrap').log(
    `Listening on ${host}:${port}; forwarded headers trusted from: ${trusted.length ? trusted.join(', ') : 'nobody'}`,
  );
}
await bootstrap();
