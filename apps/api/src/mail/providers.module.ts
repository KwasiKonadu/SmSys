import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { CHANNEL_PROVIDERS, configuredProviders } from '../notifications/providers.js';

/** The configured external channels, shared by notifications and account email. */
@Module({
  providers: [{ provide: CHANNEL_PROVIDERS, inject: [ConfigService], useFactory: (config: ConfigService<Env, true>) => configuredProviders((key) => config.get(key, { infer: true }) as string | undefined) }],
  exports: [CHANNEL_PROVIDERS],
})
export class ProvidersModule {}
