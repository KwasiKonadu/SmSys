import type { NestExpressApplication } from '@nestjs/platform-express';
import { permissionCatalog } from '../../src/access/permission-catalog.js';
import '../../src/access/permissions/index.js';
import { ImportProcessor } from '../../src/data/import/import.processor.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { as } from './onboarding.js';
import { Fixtures, login } from './test-app.js';

export const ALL_SCHOOL_PERMISSIONS = () => permissionCatalog.list('SCHOOL').map((p) => p.key);
export const csv = (...lines: string[]) => Buffer.from(lines.join('\n') + '\n');

/** Schools, people and imports, set up through the application as an administrator would. */
export function dataWorld(app: NestExpressApplication) {
  const fixtures = new Fixtures(app.get(PrismaService));
  const processor = app.get(ImportProcessor);
  let counter = 0;

  async function member(schoolId: string, permissions: string[]) {
    const user = await fixtures.user({ email: `d${++counter}-${Date.now()}@example.test`, fullName: `User ${counter}` });
    const membership = await fixtures.schoolMember(user.id, schoolId, permissions);
    return { user, membership, client: as(app, await login(app, user.email)) };
  }
  async function world(name = 'Bright Academy') {
    const school = await fixtures.school(name);
    const admin = await member(school.id, ALL_SCHOOL_PERMISSIONS());
    const base = `/schools/${school.id}`;
    const c = admin.client;
    const year = (await c.post(`${base}/academic-years`).send({ name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body as { id: string };
    await c.post(`${base}/academic-years/${year.id}/activate`).send({}).expect(200);
    return { id: school.id, name, base, admin, year };
  }
  type World = Awaited<ReturnType<typeof world>>;
  type Actor = Awaited<ReturnType<typeof member>>;

  const upload = (w: World, type: string, bytes: Buffer, who: Actor = w.admin) =>
    who.client.post(`${w.base}/imports`).query({ type, fileName: `${type}.csv` }).set('Content-Type', 'application/octet-stream').send(bytes);
  const drain = async () => {
    while (await processor.next());
  };
  const job = async (w: World, id: string) => (await w.admin.client.get(`${w.base}/imports/${id}`).expect(200)).body;
  async function validated(w: World, type: string, bytes: Buffer, mode?: string, options: object = {}) {
    const up = (await upload(w, type, bytes).expect(201)).body;
    await w.admin.client.put(`${w.base}/imports/${up.id}/mapping`).send({ mapping: up.mapping, mode: mode ?? up.mode, options }).expect(200);
    await drain();
    return job(w, up.id);
  }
  const approve = (w: World, j: { id: string; revision: number }, who: Actor = w.admin) => who.client.post(`${w.base}/imports/${j.id}/approve`).send({ revision: j.revision, confirm: true });
  async function run(w: World, type: string, bytes: Buffer, mode?: string, options?: object) {
    const ready = await validated(w, type, bytes, mode, options);
    if (ready.status !== 'READY_FOR_REVIEW') return ready;
    await approve(w, ready).expect(200);
    await drain();
    return job(w, ready.id);
  }
  return { fixtures, member, world, upload, drain, job, validated, approve, run };
}
