import { describe, expect, it } from 'vitest';
import { checkPasswordPolicy } from '../auth/password.service.js';
import { DEFAULT_ADMIN, defaultAdmin } from './default-admin.js';

const local = 'postgresql://m:p@localhost:5433/smsys';
const remote = 'postgresql://m:p@db.internal:5432/smsys';

describe('default super administrator', () => {
  it('uses the built-in account for a local development database', () => {
    expect(defaultAdmin({}, local)).toEqual(DEFAULT_ADMIN);
    expect(checkPasswordPolicy(DEFAULT_ADMIN.password)).toBeFalsy();
  });

  it('never uses the built-in password in production or on another host', () => {
    expect(defaultAdmin({}, remote)).toBeNull();
    expect(defaultAdmin({ NODE_ENV: 'production' }, local)).toBeNull();
    expect(defaultAdmin({ BOOTSTRAP_ADMIN_PASSWORD: DEFAULT_ADMIN.password }, remote)).toBeNull();
  });

  it('takes the account given in the environment', () => {
    expect(defaultAdmin({ NODE_ENV: 'production', BOOTSTRAP_ADMIN_EMAIL: 'owner@example.com', BOOTSTRAP_ADMIN_PASSWORD: 'a long private passphrase' }, remote))
      .toEqual({ email: 'owner@example.com', name: 'Super Admin', password: 'a long private passphrase' });
  });
});
