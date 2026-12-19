import type { TestingModuleBuilder } from '@nestjs/testing';
import { CHANNEL_PROVIDERS, type ChannelProvider, type OutgoingMessage } from '../../src/notifications/providers.js';

/** An email provider that keeps what it was given, so tests can follow the links. */
export function captureMail() {
  const sent: (OutgoingMessage & { to: string })[] = [];
  const provider: ChannelProvider = {
    channel: 'EMAIL',
    name: 'capture',
    send: (message) => {
      sent.push(message as OutgoingMessage & { to: string });
      return Promise.resolve({ ok: true });
    },
  };
  return {
    sent,
    install: (builder: TestingModuleBuilder) => builder.overrideProvider(CHANNEL_PROVIDERS).useValue([provider]),
    to: (email: string) => sent.filter((m) => m.to === email),
    /** The secret in the newest link sent to an address. */
    token: (email: string) => {
      const found = sent.filter((m) => m.to === email).flatMap((m) => [...m.body.matchAll(/#token=([A-Za-z0-9_-]+)/g)].map((x) => x[1]));
      if (!found.length) throw new Error(`No link was sent to ${email}`);
      return found.at(-1)!;
    },
  };
}
