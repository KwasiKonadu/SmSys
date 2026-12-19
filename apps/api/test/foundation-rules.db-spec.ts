import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { localDate } from '../src/school-config/business-date.js';
import { ALL_SCHOOL_PERMISSIONS, dataWorld } from './support/data-world.js';
import { as } from './support/onboarding.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

/** Fourteen hours ahead of UTC and eleven behind: these two are never on the same date. */
const AHEAD = 'Pacific/Kiritimati';
const BEHIND = 'Pacific/Pago_Pago';

describe('Rules that cross modules', () => {
  let app: NestExpressApplication;
  let migrator: pg.Client;
  let d: ReturnType<typeof dataWorld>;

  beforeAll(async () => {
    app = await createTestApp({ PUBLIC_REQUESTS_PER_MINUTE: 3, SMS_INBOUND_SECRET: 'a'.repeat(32) });
    migrator = await connectMigrator();
    await truncateAll(migrator);
    d = dataWorld(app);
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  /** A school in one time zone with a class and one enrolled student, in a year that covers any run of this test. */
  async function school(timeZone: string) {
    const made = await d.fixtures.school(`School ${timeZone}`);
    const w = { id: made.id, base: `/schools/${made.id}`, admin: await d.member(made.id, ALL_SCHOOL_PERMISSIONS()) };
    const c = w.admin.client;
    const send = async (method: 'post' | 'patch', path: string, body: object) => {
      const r = await c[method](`${w.base}${path}`).send(body);
      if (r.status > 299) throw new Error(`${path} ${r.status} ${JSON.stringify(r.body)}`);
      return r.body;
    };
    await send('patch', '/settings', { timeZone });
    const now = new Date().getUTCFullYear();
    const open = await send('post', '/academic-years', { name: 'Open', startDate: `${now}-01-01`, endDate: `${now + 1}-12-31` });
    await send('post', `/academic-years/${open.id}/activate`, {});
    const kind = await send('post', '/structure/kinds', { name: 'Class' });
    const unit = await send('post', '/structure/units', { kindId: kind.id, name: 'One' });
    return { ...w, send, timeZone, open, unit, today: localDate(timeZone, new Date()) };
  }

  it('takes each school’s own date as today, for defaults and for what is in the future', async () => {
    const [ahead, behind] = [await school(AHEAD), await school(BEHIND)];
    expect(ahead.today > behind.today).toBe(true);
    for (const w of [ahead, behind]) {
      const c = w.admin.client;
      expect((await c.get(`${w.base}/overview`).expect(200)).body).toMatchObject({ timeZone: w.timeZone, today: w.today });
      const student = await w.send('post', '/students', { firstName: 'Ama', lastName: 'Mensah', admissionNumber: 'A-1' });
      const enrollment = await w.send('post', `/students/${student.id}/enrollments`, { academicYearId: w.open.id, unitId: w.unit.id });
      expect(enrollment.enrolledOn).toBe(w.today);
    }
    // The leading school's today has not arrived at the trailing one.
    const register = (w: typeof ahead) => w.admin.client.post(`${w.base}/attendance/registers`).send({ academicYearId: w.open.id, unitId: w.unit.id, date: ahead.today });
    for (const w of [ahead, behind]) await w.admin.client.get(`${w.base}/attendance/settings`).expect(200);
    const accepted = await register(ahead);
    expect(JSON.stringify(accepted.body)).not.toMatch(/future/i);
    const refused = await register(behind);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(refused.body)).toMatch(/future/i);
  });

  it('keeps the date a change took effect when the school later changes its time zone', async () => {
    const w = await school(AHEAD);
    const student = await w.send('post', '/students', { firstName: 'Kofi', lastName: 'Mensah', admissionNumber: 'A-2' });
    const enrollment = await w.send('post', `/students/${student.id}/enrollments`, { academicYearId: w.open.id, unitId: w.unit.id });
    await w.send('post', `/enrollments/${enrollment.id}/end`, { outcome: 'WITHDRAW' });
    const effective = async () => (await migrator.query<{ on: string }>(`SELECT to_char(effective_on, 'YYYY-MM-DD') AS on FROM enrollment_transitions WHERE school_id = $1 ORDER BY performed_at DESC LIMIT 1`, [w.id])).rows[0].on;
    expect(await effective()).toBe(w.today);
    await w.send('patch', '/settings', { timeZone: BEHIND });
    expect(await effective()).toBe(w.today);
    expect((await w.admin.client.get(`${w.base}/overview`).expect(200)).body.today).toBe(localDate(BEHIND, new Date()));
  });

  it('filters examination and teaching reports by subject category, within the school only', async () => {
    const [w, other] = [await school('Africa/Accra'), await school('Africa/Accra')];
    const sciences = await w.send('post', '/subject-categories', { name: 'Sciences' });
    const languages = await w.send('post', '/subject-categories', { name: 'Languages' });
    for (const [name, categoryId] of [['Physics', sciences.id], ['French', languages.id]]) {
      const subject = await w.send('post', '/subjects', { name, categoryId });
      await w.send('post', `/subjects/${subject.id}/offerings`, { unitIds: [w.unit.id] });
    }
    const coverage = async (query: object) => (await w.admin.client.get(`${w.base}/reporting/reports/teaching-coverage/results`).query(query).expect(200)).body;
    expect((await coverage({})).total).toBe(2);
    const filtered = await coverage({ subjectCategoryId: sciences.id });
    expect(filtered.total).toBe(1);
    expect(JSON.stringify(filtered.rows)).toContain('Physics');
    await other.admin.client.get(`${other.base}/reporting/reports/teaching-coverage/results`).query({ subjectCategoryId: sciences.id }).expect(400);
  });

  it('slows repeated public requests, without slowing a gateway that has the secret', async () => {
    const anonymous = as(app);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await anonymous.get(`/unsubscribe/${'x'.repeat(43)}`)).status);
    expect(statuses).toEqual([404, 404, 404, 429]);
    await anonymous.post('/unsubscribe/one-click').query({ token: 'y'.repeat(43) }).expect(429);

    const reply = (secret: string) => anonymous.post('/webhooks/sms').set('Authorization', `Bearer ${secret}`).send({ from: '+233244000999', text: 'STOP' });
    for (let i = 0; i < 3; i++) await reply('wrong').expect(401);
    await reply('wrong').expect(429);
    for (let i = 0; i < 5; i++) await reply('a'.repeat(32)).expect(200);
  });
});
