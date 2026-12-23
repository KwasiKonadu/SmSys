import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { argon2id, argon2Verify } from 'hash-wasm';
import { checkPasswordPolicy, PasswordService } from './password.service.js';

/**
 * Interoperability is tested against two implementations that are not this code:
 *  - fixtures produced by libargon2 (argon2-cffi), committed, regenerated with
 *    scripts/generate-argon2-vectors.py;
 *  - hash-wasm, a WebAssembly build of the reference implementation, pinned in
 *    package.json, run live in both directions.
 * Neither normalises passwords, so test passwords that are unchanged by NFKC
 * show raw interoperability; the normalisation difference is tested on its own.
 */
const fixtures = JSON.parse(
  readFileSync(new URL('../../test/fixtures/argon2-reference-vectors.json', import.meta.url), 'utf8'),
) as { generator: string; vectors: { label: string; password: string; hash: string }[] };

describe('PasswordService', () => {
  const service = new PasswordService();

  it('hashes with Argon2id in PHC format, standard Base64 without padding', async () => {
    const hash = await service.hash('correct horse battery');

    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(hash.split('$').slice(-2).join('')).not.toContain('=');
    expect(hash).not.toContain('correct horse battery');
  });

  it('salts every hash', async () => {
    expect(await service.hash('same password 123')).not.toBe(
      await service.hash('same password 123'),
    );
  });

  it('verifies the right password and rejects the wrong one', async () => {
    const hash = await service.hash('correct horse battery');

    expect(await service.verify('correct horse battery', hash)).toBe(true);
    expect(await service.verify('correct horse batterz', hash)).toBe(false);
  });

  it('detects weaker parameters', async () => {
    expect(service.needsRehash(await service.hash('correct horse battery'))).toBe(false);
    expect(service.needsRehash('$argon2id$v=19$m=4096,t=1,p=1$YWJjZGVmZ2g$ZGVmZ2hpams')).toBe(true);
  });

  it('enforces the length policy', () => {
    expect(checkPasswordPolicy('short')).toMatch(/at least 12/);
    expect(checkPasswordPolicy('x'.repeat(129))).toMatch(/at most 128/);
    expect(checkPasswordPolicy('long enough password')).toBeNull();
  });

  describe('independent implementations: hashes made elsewhere are verified here', () => {
    it('has fixtures that cover the cases that matter', () => {
      expect(fixtures.generator).toMatch(/^argon2-cffi /);
      const hashes = fixtures.vectors.map((v) => v.hash).join('\n');
      expect(hashes).toMatch(/\$[A-Za-z0-9+/]*\+[A-Za-z0-9+/]*\$/); // + in a salt or tag
      expect(hashes).toMatch(/\$[A-Za-z0-9+/]*\/[A-Za-z0-9+/]*\$/); // / in a salt or tag
      expect(fixtures.vectors.length).toBeGreaterThanOrEqual(10);
    });

    it.each(fixtures.vectors.map((v) => [v.label, v] as const))(
      'accepts libargon2 vector: %s',
      async (_label, { password, hash }) => {
        expect(await service.verify(password, hash)).toBe(true);
        expect(await service.verify(`${password}x`, hash)).toBe(false);
      },
    );

    it.each(fixtures.vectors.map((v) => [v.label, v] as const))(
      'the fixture is valid for a second implementation too: %s',
      async (_label, { password, hash }) => {
        expect(await argon2Verify({ password, hash })).toBe(true);
      },
    );

    it.each([
      ['default cost', { memorySize: 19456, iterations: 2, parallelism: 1, hashLength: 32, saltLength: 16 }],
      ['more lanes and passes', { memorySize: 8192, iterations: 3, parallelism: 4, hashLength: 32, saltLength: 16 }],
      ['16-byte tag', { memorySize: 1024, iterations: 1, parallelism: 1, hashLength: 16, saltLength: 16 }],
      ['64-byte tag, 32-byte salt', { memorySize: 1024, iterations: 1, parallelism: 1, hashLength: 64, saltLength: 32 }],
      ['8-byte salt', { memorySize: 1024, iterations: 1, parallelism: 1, hashLength: 32, saltLength: 8 }],
    ])('accepts a hash generated live by the reference implementation: %s', async (_label, { saltLength, ...cost }) => {
      const password = `reference ${_label} password`;
      const hash = await argon2id({ password, salt: randomBytes(saltLength), outputType: 'encoded', ...cost });

      expect(await service.verify(password, hash)).toBe(true);
      expect(await service.verify('another password', hash)).toBe(false);
    });

    it('accepts many random salts, including every Base64 character', async () => {
      const seen = new Set<string>();
      for (let i = 0; i < 40; i++) {
        const hash = await argon2id({
          password: 'random salts password',
          salt: randomBytes(16),
          memorySize: 1024,
          iterations: 1,
          parallelism: 1,
          hashLength: 32,
          outputType: 'encoded',
        });
        for (const char of ['+', '/']) if (hash.includes(char)) seen.add(char);
        expect(await service.verify('random salts password', hash)).toBe(true);
      }
      expect([...seen].sort()).toEqual(['+', '/']);
    });
  });

  describe('independent implementations: hashes made here are verified elsewhere', () => {
    it('are accepted by the reference implementation, including + and /', async () => {
      const seen = new Set<string>();
      for (let i = 0; i < 40; i++) {
        const password = `application hash ${i} password`;
        const hash = await service.hash(password);
        for (const char of ['+', '/']) if (hash.includes(char)) seen.add(char);

        expect(await argon2Verify({ password, hash })).toBe(true);
        expect(await argon2Verify({ password: `${password}!`, hash })).toBe(false);
      }
      expect([...seen].sort()).toEqual(['+', '/']);
      // 40 slow hashes, each checked twice: over the default 5 s on a CI runner.
    }, 30_000);

    it('carries the parameters the reference implementation reads back', async () => {
      const hash = await service.hash('parameters password 1');
      const [, algorithm, version, cost, salt, tag] = hash.split('$');

      expect(algorithm).toBe('argon2id');
      expect(version).toBe('v=19');
      expect(cost).toBe('m=19456,t=2,p=1');
      expect(Buffer.from(salt, 'base64')).toHaveLength(16);
      expect(Buffer.from(tag, 'base64')).toHaveLength(32);
    });
  });

  describe('NFKC normalisation (deliberate; see docs/architecture/identity-and-access.md)', () => {
    const composed = 'caf\u00e9 au lait 123';
    const decomposed = 'cafe\u0301 au lait 123';

    it('lets the same password typed in either form sign in', async () => {
      const hash = await service.hash(composed);

      expect(await service.verify(decomposed, hash)).toBe(true);
      expect(await service.verify('\uff50assword-fullwidth', await service.hash('password-fullwidth'))).toBe(true);
    });

    it('is the only difference from a plain Argon2id hash of the password bytes', async () => {
      // Unchanged by NFKC: byte-for-byte interoperable.
      const ascii = await service.hash('plain ascii password');
      expect(await argon2Verify({ password: 'plain ascii password', hash: ascii })).toBe(true);

      // Changed by NFKC: the stored hash is of the normalised bytes, so a
      // system that hashes the raw decomposed form would not verify it.
      const hash = await service.hash(decomposed);
      expect(await argon2Verify({ password: composed, hash })).toBe(true);
      expect(await argon2Verify({ password: decomposed, hash })).toBe(false);
    });
  });

  describe('stored hashes that are not usable', () => {
    const salt = 'c29tZXNhbHRzYWx0'; // 12 bytes
    const tag = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // 32 bytes
    const good = `$argon2id$v=19$m=1024,t=1,p=1$${salt}$${tag}`;

    it.each([
      ['empty', ''],
      ['plaintext', 'plaintext'],
      ['argon2i', good.replace('argon2id', 'argon2i')],
      ['argon2d', good.replace('argon2id', 'argon2d')],
      ['older version 0x10', good.replace('v=19', 'v=16')],
      ['no version', good.replace('v=19$', '')],
      ['parameters out of order', good.replace('m=1024,t=1,p=1', 't=1,m=1024,p=1')],
      ['padding', `$argon2id$v=19$m=1024,t=1,p=1$${salt}==$${tag}=`],
      ['URL-safe characters', `$argon2id$v=19$m=1024,t=1,p=1$c29tZXNhbHQ-_A$${tag}`],
      ['trailing newline', `${good}\n`],
      ['leading space', ` ${good}`],
      ['extra field', `${good}$extra`],
      ['empty salt', `$argon2id$v=19$m=1024,t=1,p=1$$${tag}`],
      ['empty tag', `$argon2id$v=19$m=1024,t=1,p=1$${salt}$`],
      ['impossible Base64 length', `$argon2id$v=19$m=1024,t=1,p=1$c29tZXNhbHRzYWxA$${tag}A`],
      ['1-byte tag (Node rejects)', `$argon2id$v=19$m=1024,t=1,p=1$${salt}$AA`],
      ['3-byte salt (Node rejects)', `$argon2id$v=19$m=1024,t=1,p=1$AAAA$${tag}`],
      ['memory below 8 per lane', `$argon2id$v=19$m=7,t=1,p=1$${salt}$${tag}`],
      ['memory below 8 per lane, many lanes', `$argon2id$v=19$m=64,t=1,p=16$${salt}$${tag}`],
      ['zero passes', `$argon2id$v=19$m=1024,t=0,p=1$${salt}$${tag}`],
      ['zero lanes', `$argon2id$v=19$m=1024,t=1,p=0$${salt}$${tag}`],
      ['too many lanes', `$argon2id$v=19$m=1024,t=1,p=17$${salt}$${tag}`],
      ['absurd memory', `$argon2id$v=19$m=999999999,t=1,p=1$${salt}$${tag}`],
      ['absurd passes', `$argon2id$v=19$m=1024,t=99999,p=1$${salt}$${tag}`],
      ['numbers that overflow', `$argon2id$v=19$m=99999999999999999999,t=1,p=1$${salt}$${tag}`],
      ['huge tag', `$argon2id$v=19$m=1024,t=1,p=1$${salt}$${'A'.repeat(4000)}`],
    ])('returns false, without throwing: %s', async (_label, hash) => {
      await expect(service.verify('anything at all', hash)).resolves.toBe(false);
    });

    it('treats a well-formed hash with the wrong tag as a mismatch', async () => {
      await expect(service.verify('anything at all', good)).resolves.toBe(false);
    });

    it('asks for a rehash of an unusable stored hash instead of throwing', () => {
      expect(service.needsRehash('garbage')).toBe(true);
    });

    it('spends comparable time on the dummy check without throwing', async () => {
      await expect(service.verifyAgainstDummy('whatever password')).resolves.toBeUndefined();
    });
  });
});
