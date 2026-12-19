import { isAddressOrCidr, parseOrigins, validateEnv } from './env.validation.js';

const DATABASE_URL = 'postgresql://user:secret@localhost:5433/db';
const STRONG = 'postgresql://smsys_app:Zk3vQ9-long-random@localhost:5433/db';
const STORAGE = {
  STORAGE_BUCKET: 'documents',
  STORAGE_ACCESS_KEY_ID: 'key-id',
  STORAGE_SECRET_ACCESS_KEY: 'key-secret',
};

describe('validateEnv', () => {
  it('applies defaults', () => {
    expect(validateEnv({ ...STORAGE, DATABASE_URL })).toMatchObject({
      PORT: 4000,
      WEB_ORIGIN: 'http://localhost:3000',
      HOST: '127.0.0.1',
      TRUST_PROXY: [],
      LOGIN_FAILURES_PER_MINUTE: 30,
      SESSION_IDLE_MINUTES: 120,
      SESSION_ABSOLUTE_HOURS: 12,
      COOKIE_SECURE: false,
    });
  });

  it('refuses a development origin or plain HTTP in production', () => {
    const production = { ...STORAGE, DATABASE_URL: STRONG, NODE_ENV: 'production', TRUST_PROXY: '' };
    expect(() => validateEnv(production)).toThrow('WEB_ORIGIN');
    expect(() => validateEnv({ ...production, WEB_ORIGIN: 'http://school.example' })).toThrow('https');
    expect(() => validateEnv({ ...production, WEB_ORIGIN: 'https://school.example,http://localhost:3000' })).not.toThrow();
  });

  const PRODUCTION = { ...STORAGE, DATABASE_URL: 'postgresql://smsys_app:Zk3vQ9-long-random@db.internal:5432/smsys', NODE_ENV: 'production', TRUST_PROXY: '10.0.1.5', WEB_ORIGIN: 'https://school.example' };

  it('accepts a complete production configuration', () => {
    expect(validateEnv(PRODUCTION)).toMatchObject({ COOKIE_SECURE: true });
    expect(() => validateEnv({ ...PRODUCTION, STORAGE_ENDPOINT: 'http://storage:9000' })).not.toThrow();
  });

  it.each([
    ['MIGRATION_DATABASE_URL', { MIGRATION_DATABASE_URL: 'postgresql://smsys_migrator:x@db/smsys' }],
    ['POSTGRES_SUPERUSER_PASSWORD', { POSTGRES_SUPERUSER_PASSWORD: 'x' }],
    ['DATABASE_URL', { DATABASE_URL: 'postgresql://smsys_app:change-me@db.internal/smsys' }],
    ['STORAGE_SECRET_ACCESS_KEY', { STORAGE_SECRET_ACCESS_KEY: 'minioadmin' }],
    ['COOKIE_SECURE', { COOKIE_SECURE: 'false' }],
    ['TRUST_PROXY', { TRUST_PROXY: undefined }],
    ['TRUST_PROXY', { TRUST_PROXY: '0.0.0.0/0' }],
    ['STORAGE_ENDPOINT', { STORAGE_ENDPOINT: 'http://objects.example.com' }],
    ['EMAIL_PROVIDER_URL', { EMAIL_PROVIDER_URL: 'http://mail.example.com/send' }],
  ])('refuses to start production with an unsafe %s, naming it without its value', (name, change) => {
    const run = () => validateEnv({ ...PRODUCTION, ...change });
    expect(run).toThrow(name);
    expect(run).not.toThrow(/change-me|minioadmin|Zk3vQ9|:x@/);
  });

  it.each(['postgres', 'smsys_migrator'])('refuses to run as %s, without echoing the password', (user) => {
    const run = () => validateEnv({ ...STORAGE, DATABASE_URL: `postgresql://${user}:secret@localhost:5433/db` });
    expect(run).toThrow('runtime role');
    expect(run).not.toThrow('secret');
  });

  it('converts numbers', () => {
    expect(validateEnv({ ...STORAGE, DATABASE_URL, PORT: '5000' }).PORT).toBe(5000);
  });

  it('makes cookies secure in production unless told otherwise', () => {
    const production = { ...STORAGE, DATABASE_URL: STRONG, TRUST_PROXY: '', NODE_ENV: 'production', WEB_ORIGIN: 'https://school.example' };
    expect(validateEnv(production).COOKIE_SECURE).toBe(true);
    expect(() => validateEnv({ ...production, COOKIE_SECURE: 'false' })).toThrow('COOKIE_SECURE');
    // A production build tried out on one machine, over plain HTTP.
    expect(validateEnv({ ...production, WEB_ORIGIN: 'http://localhost:3100', COOKIE_SECURE: 'false' }).COOKIE_SECURE).toBe(false);
  });

  it.each(['abc', '', '0', '70000', '1.5'])('rejects PORT=%j', (PORT) => {
    expect(() => validateEnv({ ...STORAGE, DATABASE_URL, PORT })).toThrow('PORT');
  });

  it.each([undefined, '', 'mysql://user:secret@host/db'])(
    'rejects DATABASE_URL=%j without echoing it',
    (url) => {
      expect(() => validateEnv({ ...STORAGE, DATABASE_URL: url })).toThrow('DATABASE_URL');
      expect(() => validateEnv({ ...STORAGE, DATABASE_URL: url })).not.toThrow(/secret/);
    },
  );

  it('trusts no proxy unless addresses are listed', () => {
    expect(validateEnv({ ...STORAGE, DATABASE_URL, TRUST_PROXY: '' }).TRUST_PROXY).toEqual([]);
    expect(
      validateEnv({ ...STORAGE, DATABASE_URL, TRUST_PROXY: ' 10.0.0.0/8, 172.18.0.5 ,fd00::/8' }).TRUST_PROXY,
    ).toEqual(['10.0.0.0/8', '172.18.0.5', 'fd00::/8']);
  });

  it.each(['1', 'true', 'loopback', '10.0.0.0/33', '::1/129', '10.0.0.256', '10.0.0.1/8/8', 'example.com'])(
    'rejects TRUST_PROXY=%j, which is not an address or range',
    (TRUST_PROXY) => {
      expect(() => validateEnv({ ...STORAGE, DATABASE_URL, TRUST_PROXY })).toThrow('TRUST_PROXY');
    },
  );

  it.each([
    ['10.1.2.3', true],
    ['10.0.0.0/8', true],
    ['::1', true],
    ['2001:db8::/32', true],
    ['10.0.0.0/', false],
    ['', false],
  ])('classifies %j as an address or range: %s', (value, expected) => {
    expect(isAddressOrCidr(value)).toBe(expected);
  });

  it('allows 30 failed sign-ins per address per minute by default', () => {
    expect(validateEnv({ ...STORAGE, DATABASE_URL }).LOGIN_FAILURES_PER_MINUTE).toBe(30);
  });

  it('listens on loopback by default and accepts another interface', () => {
    expect(validateEnv({ ...STORAGE, DATABASE_URL }).HOST).toBe('127.0.0.1');
    expect(validateEnv({ ...STORAGE, DATABASE_URL, HOST: '10.0.0.5' }).HOST).toBe('10.0.0.5');
  });

  it('parses a list of origins', () => {
    expect(parseOrigins('http://a.test/, http://b.test')).toEqual([
      'http://a.test',
      'http://b.test',
    ]);
  });

  describe('document storage', () => {
    it('is required, and says which settings are missing without echoing any value', () => {
      const attempt = () => validateEnv({ DATABASE_URL, STORAGE_SECRET_ACCESS_KEY: 'do-not-print-this' });
      expect(attempt).toThrow('STORAGE_BUCKET');
      expect(attempt).toThrow('STORAGE_ACCESS_KEY_ID');
      expect(attempt).not.toThrow(/do-not-print-this/);
    });

    it('defaults to AWS-style addressing and region, and reads a custom server', () => {
      const defaults = validateEnv({ ...STORAGE, DATABASE_URL });
      expect(defaults).toMatchObject({ STORAGE_REGION: 'us-east-1', STORAGE_FORCE_PATH_STYLE: false });
      expect(defaults.STORAGE_ENDPOINT).toBeUndefined();
      expect(
        validateEnv({ ...STORAGE, DATABASE_URL, STORAGE_ENDPOINT: 'http://localhost:9000', STORAGE_FORCE_PATH_STYLE: 'true' }),
      ).toMatchObject({ STORAGE_ENDPOINT: 'http://localhost:9000', STORAGE_FORCE_PATH_STYLE: true });
    });

    it('rejects a malformed endpoint or bucket name', () => {
      expect(() => validateEnv({ ...STORAGE, DATABASE_URL, STORAGE_ENDPOINT: 'not a url' })).toThrow('STORAGE_ENDPOINT');
      expect(() => validateEnv({ ...STORAGE, DATABASE_URL, STORAGE_BUCKET: 'Bad_Bucket' })).toThrow('STORAGE_BUCKET');
    });
  });
});
