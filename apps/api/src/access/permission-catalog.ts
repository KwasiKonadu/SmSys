export type PermissionScope = 'PLATFORM' | 'SCHOOL';
export type PlatformPermissionKey = `platform.${string}`;
export type SchoolPermissionKey = `school.${string}`;
export type PermissionKey = PlatformPermissionKey | SchoolPermissionKey;

export interface PermissionDefinition {
  key: PermissionKey;
  scope: PermissionScope;
  description: string;
}

const KEY_PATTERN = /^(platform|school)(\.[a-z][a-z0-9_]*){2,}$/;

/**
 * The application's permissions, defined in code and registered by each module.
 * Roles in the database refer to these keys. A key's prefix fixes its scope, so
 * a platform permission can never satisfy a school check, or the reverse.
 */
export class PermissionCatalog {
  private readonly definitions = new Map<string, PermissionDefinition>();

  register(definitions: Record<string, { key: PermissionKey; description: string }>) {
    for (const { key, description } of Object.values(definitions)) {
      if (!KEY_PATTERN.test(key)) {
        throw new Error(`Invalid permission key "${key}": use scope.resource.action`);
      }
      if (this.definitions.has(key)) {
        throw new Error(`Permission "${key}" is already registered`);
      }
      this.definitions.set(key, { key, description, scope: scopeOf(key) });
    }
  }

  has(key: string): key is PermissionKey {
    return this.definitions.has(key);
  }

  get(key: string) {
    return this.definitions.get(key);
  }

  list(scope?: PermissionScope): PermissionDefinition[] {
    return [...this.definitions.values()].filter((d) => !scope || d.scope === scope);
  }

  /** Keeps only keys that exist in the catalog with the given scope. */
  inScope(keys: Iterable<string>, scope: PermissionScope): Set<PermissionKey> {
    const allowed = new Set<PermissionKey>();
    for (const key of keys) {
      if (this.definitions.get(key)?.scope === scope) allowed.add(key as PermissionKey);
    }
    return allowed;
  }
}

export function scopeOf(key: string): PermissionScope {
  return key.startsWith('platform.') ? 'PLATFORM' : 'SCHOOL';
}

export const permissionCatalog = new PermissionCatalog();

/**
 * Registers permissions and returns them for use in decorators. Modules call
 * this from their own `*.permissions.ts` file, then add that file to
 * `permissions/index.ts`.
 */
export function definePermissions<
  const T extends Record<string, { key: PermissionKey; description: string }>,
>(definitions: T): { [K in keyof T]: T[K]['key'] } {
  permissionCatalog.register(definitions);
  return Object.fromEntries(
    Object.entries(definitions).map(([name, { key }]) => [name, key]),
  ) as { [K in keyof T]: T[K]['key'] };
}
