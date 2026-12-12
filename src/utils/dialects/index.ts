import type { DatabaseType } from '@/types';
import { mysql } from './mysql';
import { postgresql } from './postgresql';
import { sqlserver } from './sqlserver';
import { isKnownType, parseType, typeFamily, typeKey, type Dialect, type WithDatabaseType } from './types';

export { isKnownType, parseType, typeFamily, typeKey };
export type { Dialect };

export const DEFAULT_DATABASE_TYPE: DatabaseType = 'sqlserver';

const DIALECTS: Record<DatabaseType, Dialect> = { sqlserver, postgresql, mysql };

export const ALL_DIALECTS = Object.values(DIALECTS);

/** Diagrams saved before databaseType existed are SQL Server. */
export function getDialect(diagram?: WithDatabaseType | null): Dialect {
  return DIALECTS[diagram?.databaseType ?? DEFAULT_DATABASE_TYPE] ?? DIALECTS[DEFAULT_DATABASE_TYPE];
}

/**
 * Whether a type can auto-increment in any database. Deliberately not tied to the diagram's
 * own: switching database must not make editing a column drop a flag it had.
 */
export function canAutoIncrement(type: string): boolean {
  const key = typeKey(type);
  return ALL_DIALECTS.some((d) => d.autoIncrementTypes.includes(key) || d.serialTypes?.[key] !== undefined);
}

/** A type that belongs to another supported database. Unknown names don't count: they may be
 *  the user's own enums or domains. */
export function isForeignType(dialect: Dialect, type: string): boolean {
  if (isKnownType(dialect, type)) return false;
  return ALL_DIALECTS.some((d) => d !== dialect && isKnownType(d, type));
}

/** Type for a foreign key column: same as its parent's, minus the auto-increment part. */
export function foreignKeyType(dialect: Dialect, parentType: string): string {
  return dialect.serialTypes?.[typeKey(parentType)] ?? parentType;
}

export function areTypesCompatible(dialect: Dialect, a: string, b: string): boolean {
  if (a === b) return true;
  const group = (type: string) =>
    typeFamily(dialect, type)
    // A type from another database (already warned about) still compares by its own family.
    ?? (isKnownType(dialect, type) ? undefined : ALL_DIALECTS.map((d) => typeFamily(d, type)).find(Boolean))
    ?? foreignKeyType(dialect, type).trim().replace(/\s+/g, ' ').toUpperCase();
  return group(a) === group(b);
}

/** Normalizes the case of built-in types only; names of enums or domains and quoted values
 *  like ENUM('Active') keep theirs. */
export function withTypeCase(type: string, to: 'upper' | 'lower'): string {
  if (/['"]/.test(type) || !ALL_DIALECTS.some((d) => isKnownType(d, type))) return type;
  return to === 'upper' ? type.toUpperCase() : type.toLowerCase();
}

export function dialectFromDBML(databaseType: string | undefined): Dialect {
  return ALL_DIALECTS.find((d) => databaseType && d.dbmlPattern.test(databaseType)) ?? DIALECTS[DEFAULT_DATABASE_TYPE];
}

/**
 * Splits a type into the base type and parameter the type selector can edit, or null when it
 * has to be shown as it is: arrays, enums, domains, types of another database…
 */
export function toEditableType(dialect: Dialect, type: string): { base: string; param: string } | null {
  const { name, param, isArray } = parseType(type);
  if (isArray || !dialect.baseTypes.includes(name)) return null;
  if (param && !dialect.paramTypes.includes(name)) return null;
  return { base: name, param };
}

/** Builds a type from the selector's parts, dropping a parameter the base type can't take. */
export function buildType(dialect: Dialect, base: string, param: string): string {
  const isValid = param !== '' && dialect.paramTypes.includes(base) && dialect.validateTypeParam(base, param) === null;
  const finalParam = isValid ? param : dialect.requiredParams?.[base];
  return finalParam ? `${base}(${finalParam})` : base;
}
