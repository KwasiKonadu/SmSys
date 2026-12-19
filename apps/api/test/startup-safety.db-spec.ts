import { describe, expect, inject, it } from 'vitest';

describe('startup safety', () => {
  it('refuses to start with a role that can change the schema, whatever it is called', async () => {
    const { PrismaService, PrivilegedRoleError } = await import('../src/prisma/prisma.service.js');
    const privileged = new PrismaService({ get: () => inject('migratorDatabaseUrl') } as never);
    await expect(privileged.onModuleInit()).rejects.toBeInstanceOf(PrivilegedRoleError);
    await privileged.$disconnect();

    const runtime = new PrismaService({ get: () => inject('appDatabaseUrl') } as never);
    await expect(runtime.onModuleInit()).resolves.toBeUndefined();
    await runtime.$disconnect();
  });
});
