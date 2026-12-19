import { PermissionCatalog, scopeOf } from './permission-catalog.js';

describe('PermissionCatalog', () => {
  const entry = (key: string) => ({ A: { key: key as 'school.a.b', description: 'd' } });

  it('registers permissions with a scope taken from the key', () => {
    const catalog = new PermissionCatalog();
    catalog.register({
      ...entry('school.students.read'),
      B: { key: 'platform.schools.read', description: 'd' },
    });

    expect(catalog.list('SCHOOL').map((p) => p.key)).toEqual(['school.students.read']);
    expect(catalog.list('PLATFORM').map((p) => p.key)).toEqual(['platform.schools.read']);
  });

  it.each(['students.read', 'school.read', 'School.students.Read', 'school..read', 'admin.students.read'])(
    'rejects the malformed key %j',
    (key) => {
      expect(() => new PermissionCatalog().register(entry(key))).toThrow(/Invalid permission key/);
    },
  );

  it('rejects duplicates', () => {
    const catalog = new PermissionCatalog();
    catalog.register(entry('school.students.read'));
    expect(() => catalog.register(entry('school.students.read'))).toThrow(/already registered/);
  });

  it('never lets a key count in the other scope', () => {
    const catalog = new PermissionCatalog();
    catalog.register({
      ...entry('school.students.read'),
      B: { key: 'platform.schools.read', description: 'd' },
    });

    expect([...catalog.inScope(['platform.schools.read', 'school.students.read', 'school.unknown.x'], 'SCHOOL')]).toEqual([
      'school.students.read',
    ]);
    expect(scopeOf('platform.schools.read')).toBe('PLATFORM');
  });
});
