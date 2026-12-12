import type { DatabaseType, Diagram } from '@/types';

export type TypeFamily = 'numeric' | 'text' | 'date' | 'boolean';

/**
 * Everything that changes from one database to another. Supporting a new one means writing
 * another object like these and registering it in ./index — nothing else should branch on
 * the database.
 */
export interface Dialect {
  id: DatabaseType;
  /** Name shown in the UI and in messages. */
  label: string;
  /** Full product name, for the SQL header and preview. */
  productName: string;
  /** What the generated script is called in the UI. */
  sqlLabel: string;
  /** Value written to DBML's `database_type`, and the pattern that recognizes it on import. */
  dbmlName: string;
  dbmlPattern: RegExp;

  /** Undefined when tables normally carry no schema prefix. */
  defaultSchema?: string;

  // -- Types. Names are uppercase and carry no parameter: "TIMESTAMP WITH TIME ZONE".
  /** Offered in the type selector. */
  baseTypes: string[];
  /** Valid in this database but not offered: synonyms, deprecated or niche types. */
  otherTypes: string[];
  families: Record<TypeFamily, string[]>;
  /** Types whose "(…)" can be edited, and the parameter to use when one is mandatory. */
  paramTypes: string[];
  requiredParams?: Record<string, string>;
  validateTypeParam: (name: string, param: string) => string | null;
  autoIncrementTypes: string[];
  /** Types that auto-increment by themselves → the plain type a foreign key to them needs. */
  serialTypes?: Record<string, string>;
  supportsArrays?: boolean;
  defaultColumnType: string;
  idColumnType: string;

  // -- Validation
  /** Recognizes a default that stamps the current time, and how to suggest one. */
  nowPattern: RegExp;
  nowSuggestion: string;
  rejectsMultipleCascadePaths?: boolean;
  rejectsSetDefault?: boolean;
  /** What happens with SET NULL over a NOT NULL column. */
  setNullOnNotNull: string;

  // -- DDL
  headerTagline: string;
  quoteIdentifier: (name: string) => string;
  /** Statements that open the script. */
  prologue: string[];
  /** Line that closes each batch (T-SQL's GO). */
  batchSeparator?: string;
  autoIncrementClause: string;
  isExpressionDefault: (value: string) => boolean;
  formatDefault: (value: string, type: string) => string;
  /** Whether foreign key columns need an explicit index. */
  indexForeignKeys: boolean;
}

export interface ParsedType {
  /** Uppercase name without parameter or array suffix, e.g. "TIMESTAMP WITH TIME ZONE". */
  name: string;
  param: string;
  isArray: boolean;
}

/** Splits a column type. Types that don't follow the usual shape keep their whole text as name. */
export function parseType(type: string): ParsedType {
  const trimmed = type.trim();
  const m = trimmed.match(/^([^()[\]]+?)\s*(?:\(([^()]*)\)\s*([^()[\]]*?))?\s*((?:\[\d*\]\s*)*)$/);
  if (!m) return { name: trimmed.toUpperCase(), param: '', isArray: false };
  return {
    name: `${m[1]} ${m[3] ?? ''}`.trim().replace(/\s+/g, ' ').toUpperCase(),
    param: (m[2] ?? '').trim(),
    isArray: m[4] !== '',
  };
}

/** Name used to look a type up: MySQL's numeric modifiers don't make it a different type. */
export function typeKey(type: string): string {
  return parseType(type).name.replace(/ (UNSIGNED|SIGNED|ZEROFILL)\b/g, '');
}

export function isKnownType(dialect: Dialect, type: string): boolean {
  if (parseType(type).isArray && !dialect.supportsArrays) return false;
  const key = typeKey(type);
  return dialect.baseTypes.includes(key) || dialect.otherTypes.includes(key);
}

export function typeFamily(dialect: Dialect, type: string): TypeFamily | undefined {
  if (parseType(type).isArray) return undefined;
  const key = typeKey(type);
  return (Object.keys(dialect.families) as TypeFamily[]).find((f) => dialect.families[f].includes(key));
}

export type WithDatabaseType = Pick<Diagram, 'databaseType'>;

// -- Parameter checks shared by the dialects ------------------------------------------------

export function checkWholeNumber(name: string, param: string, min: number, max: number): string | null {
  const n = Number(param);
  return /^\d+$/.test(param) && n >= min && n <= max
    ? null
    : `${name}(n) requires a whole number between ${min} and ${max}`;
}

export function checkPrecisionScale(name: string, param: string, maxPrecision: number): string | null {
  const m = param.match(/^(\d+)(?:\s*,\s*(\d+))?$/);
  if (!m) return `${name}(precision, scale) requires numbers, e.g. 10,2`;
  const precision = Number(m[1]);
  const scale = m[2] !== undefined ? Number(m[2]) : 0;
  if (precision < 1 || precision > maxPrecision) return `Precision must be between 1 and ${maxPrecision}`;
  if (scale > precision) return `Scale can't be greater than the precision (${precision})`;
  return null;
}

// -- Default values shared by PostgreSQL and MySQL ------------------------------------------

const NUMBER = /^-?\d+(\.\d+)?$/;
const NILADIC = 'CURRENT_DATE|CURRENT_TIME|CURRENT_TIMESTAMP|LOCALTIME|LOCALTIMESTAMP|CURRENT_USER|SESSION_USER';

const EXPRESSIONS = [
  /^NULL$/i,
  /^\(.*\)$/s, // already parenthesized
  /^[A-Z]?'(?:[^']|'')*'$/is, // already a literal: 'x', b'0', E'\n'
  /^(?:[A-Z]?'(?:[^']|'')*'|[\w.]+)\s*::\s*\w.*$/is, // cast: '{}'::jsonb
  /^ARRAY\s*\[.*\]/is,
  // CURRENT_DATE, now(), gen_random_uuid(), nextval('seq'), now() + interval '1 day'
  new RegExp(`^(?:(?:${NILADIC})(?:\\(\\d*\\))?|[A-Z_][\\w.]*\\(.*\\))(?:\\s*(?:::|[-+*/]|\\|\\||ON UPDATE\\b).*)?$`, 'is'),
];

/** Whether a default is SQL to emit as written, rather than the text of a value to quote. */
export function isStandardExpression(value: string): boolean {
  return EXPRESSIONS.some((re) => re.test(value));
}

export function isNumber(value: string): boolean {
  return NUMBER.test(value);
}
