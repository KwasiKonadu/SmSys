import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { permissionCatalog } from '../src/access/permission-catalog.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { as, type Client } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, truncateAll } from './support/test-app.js';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
}

/**
 * Every route the application actually serves, called by people who must not get in. Routes are read from the
 * running router, so a new one is covered without anyone remembering to add it here.
 */
describe('Every route keeps outsiders out', () => {
  let app: NestExpressApplication;
  let migrator: pg.Client;
  let outsider: Client;
  let schoolId: string;
  let routes: { method: Method; path: string }[];

  beforeAll(async () => {
    app = await createTestApp();
    migrator = await connectMigrator();
    await truncateAll(migrator);
    const fixtures = new Fixtures(app.get(PrismaService));
    const school = await fixtures.school('Guarded School');
    schoolId = school.id;
    // The strongest outsider: every school permission, at a different school.
    const elsewhere = await fixtures.school('Elsewhere');
    const user = await fixtures.user({ email: 'outsider@example.test', fullName: 'Outsider' });
    await fixtures.schoolMember(user.id, elsewhere.id, permissionCatalog.list('SCHOOL').map((p) => p.key));
    outsider = as(app, await login(app, user.email));
    const router = (app.getHttpAdapter().getInstance() as { router: { stack: Layer[] } }).router;
    routes = router.stack.flatMap((layer) => (layer.route ? Object.keys(layer.route.methods).map((method) => ({ method: method as Method, path: layer.route!.path })) : []));
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  const filled = (path: string) => path.replace(':schoolId', schoolId).replace(/:\w+/g, '00000000-0000-7000-8000-000000000000');

  it('answers a member of another school as if the school did not exist, on every school route', async () => {
    const school = routes.filter((r) => r.path.startsWith('/schools/:schoolId'));
    expect(school.length).toBeGreaterThan(150);
    const let_in: string[] = [];
    for (const { method, path } of school) {
      const { status } = await outsider[method](filled(path));
      if (status !== 404) let_in.push(`${method.toUpperCase()} ${path} → ${status}`);
    }
    expect(let_in).toEqual([]);
  }, 120_000);

  it('refuses platform routes to someone with no platform role', async () => {
    const platform = routes.filter((r) => r.path.startsWith('/platform'));
    expect(platform.length).toBeGreaterThan(5);
    const let_in: string[] = [];
    for (const { method, path } of platform) {
      const { status } = await outsider[method](filled(path));
      if (status !== 403 && status !== 404) let_in.push(`${method.toUpperCase()} ${path} → ${status}`);
    }
    expect(let_in).toEqual([]);
  });

  it('asks everyone else to sign in, apart from a short list of public routes', async () => {
    const PUBLIC = [
      'post /auth/login', 'get /health', 'get /health/ready', 'get /unsubscribe/:token', 'post /unsubscribe', 'post /unsubscribe/one-click',
      'post /webhooks/sms', 'post /onboarding/accounts', 'post /invitations/inspect', 'post /invitations/activate',
      'post /auth/password/forgot', 'post /auth/password/reset',
      'get /public/schools/:slug', 'get /public/schools/:slug/logo',
    ];
    const anonymous = as(app);
    const open: string[] = [];
    for (const { method, path } of routes) {
      if (PUBLIC.includes(`${method} ${path}`)) continue;
      const { status } = await anonymous[method](filled(path));
      if (status !== 401) open.push(`${method.toUpperCase()} ${path} → ${status}`);
    }
    expect(open).toEqual([]);
  }, 120_000);
});
