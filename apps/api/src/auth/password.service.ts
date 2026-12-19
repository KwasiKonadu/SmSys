import {
  argon2,
  randomBytes,
  timingSafeEqual,
  type Argon2Parameters,
} from 'node:crypto';
import { Injectable } from '@nestjs/common';

// OWASP minimum for Argon2id: 19 MiB, 2 passes, 1 lane.
const MEMORY_KIB = 19456;
const PASSES = 2;
const PARALLELISM = 1;
const TAG_LENGTH = 32;
const SALT_LENGTH = 16;

// Upper bounds when verifying, so a corrupted stored hash cannot exhaust memory.
const MAX_MEMORY_KIB = 262144;
const MAX_PASSES = 10;

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

function derive(password: string, parameters: Omit<Argon2Parameters, 'message'>) {
  return new Promise<Buffer>((resolve, reject) => {
    argon2(
      'argon2id',
      { ...parameters, message: Buffer.from(password.normalize('NFKC')) },
      (error, key) => (error ? reject(error) : resolve(Buffer.from(key))),
    );
  });
}

/**
 * Argon2id hashing with the built-in Node.js implementation, stored as a PHC
 * string: `$argon2id$v=19$m=…,t=…,p=…$<salt>$<hash>`, with salt and hash in
 * standard Base64 without padding, as the reference implementation writes them.
 * Hashes made by other standard Argon2 libraries verify here, and the reverse.
 *
 * One deliberate difference: passwords are NFKC-normalised before hashing (see
 * docs/architecture/identity-and-access.md). It changes nothing for ASCII.
 */
@Injectable()
export class PasswordService {
  private dummyHash?: Promise<string>;

  async hash(password: string): Promise<string> {
    const nonce = randomBytes(SALT_LENGTH);
    const tag = await derive(password, {
      nonce,
      memory: MEMORY_KIB,
      passes: PASSES,
      parallelism: PARALLELISM,
      tagLength: TAG_LENGTH,
    });
    return `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}$${encode(nonce)}$${encode(tag)}`;
  }

  /** Never throws: anything that is not a verifiable Argon2id hash is a mismatch. */
  async verify(password: string, hash: string): Promise<boolean> {
    const parsed = parse(hash);
    if (!parsed) return false;

    try {
      const actual = await derive(password, {
        nonce: parsed.nonce,
        memory: parsed.memory,
        passes: parsed.passes,
        parallelism: parsed.parallelism,
        tagLength: parsed.tag.length,
      });
      return actual.length === parsed.tag.length && timingSafeEqual(actual, parsed.tag);
    } catch {
      // Parameters that Node's implementation rejects.
      return false;
    }
  }

  /** Whether a stored hash uses weaker parameters than the current ones. */
  needsRehash(hash: string): boolean {
    const parsed = parse(hash);
    return (
      !parsed ||
      parsed.memory < MEMORY_KIB ||
      parsed.passes < PASSES ||
      parsed.parallelism !== PARALLELISM
    );
  }

  /**
   * Spends the same time as a real check. Used when no account matches, so the
   * response time does not reveal whether an email address is registered.
   */
  async verifyAgainstDummy(password: string): Promise<void> {
    this.dummyHash ??= this.hash(randomBytes(16).toString('hex'));
    await this.verify(password, await this.dummyHash);
  }
}

export function checkPasswordPolicy(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${PASSWORD_MAX_LENGTH} characters`;
  }
  return null;
}

/** Standard Base64 without padding, as in the PHC string format. */
const encode = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '');

// What Node's implementation accepts, plus caps so a corrupt value cannot
// request unbounded work.
const MIN_SALT_BYTES = 8;
const MIN_TAG_BYTES = 4;
const MAX_FIELD_BYTES = 256;

function parse(hash: string) {
  const match =
    /^\$argon2id\$v=19\$m=(\d{1,9}),t=(\d{1,9}),p=(\d{1,9})\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(hash);
  if (!match) return null;

  const memory = Number(match[1]);
  const passes = Number(match[2]);
  const parallelism = Number(match[3]);
  const nonce = Buffer.from(match[4], 'base64');
  const tag = Buffer.from(match[5], 'base64');

  if (
    parallelism < 1 ||
    parallelism > 16 ||
    passes < 1 ||
    passes > MAX_PASSES ||
    memory < 8 * parallelism ||
    memory > MAX_MEMORY_KIB ||
    nonce.length < MIN_SALT_BYTES ||
    nonce.length > MAX_FIELD_BYTES ||
    tag.length < MIN_TAG_BYTES ||
    tag.length > MAX_FIELD_BYTES ||
    // Base64 without padding of a whole number of bytes only has these lengths.
    match[4].length % 4 === 1 ||
    match[5].length % 4 === 1
  ) {
    return null;
  }

  return { memory, passes, parallelism, nonce, tag };
}
