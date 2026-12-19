/**
 * The super administrator a new installation starts with. The built-in password is in the source code, so it
 * is only ever used for a database on this machine outside production.
 */
export const DEFAULT_ADMIN = { email: 'superadmin@smsys.test', name: 'Super Admin', password: 'SuperAdmin-Local-2026!' };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export const isLocalDevelopment = (databaseUrl: string, nodeEnv: string | undefined) =>
  nodeEnv !== 'production' && LOCAL_HOSTS.has(new URL(databaseUrl).hostname);

/** Who to create when none is named. Null when there is no safe password to give them. */
export function defaultAdmin(env: Record<string, string | undefined>, databaseUrl: string) {
  const local = isLocalDevelopment(databaseUrl, env.NODE_ENV);
  const password = env.BOOTSTRAP_ADMIN_PASSWORD || (local ? DEFAULT_ADMIN.password : undefined);
  if (!password || (!local && password === DEFAULT_ADMIN.password)) return null;
  return { email: env.BOOTSTRAP_ADMIN_EMAIL || DEFAULT_ADMIN.email, name: env.BOOTSTRAP_ADMIN_NAME || DEFAULT_ADMIN.name, password };
}
