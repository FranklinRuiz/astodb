import { checkPrecisionScale, checkWholeNumber, type Dialect } from './types';

const INTEGER_TYPES = ['INT', 'BIGINT', 'SMALLINT', 'TINYINT'];

// Niladic T-SQL builtins that are called without parentheses.
const NILADIC_FUNCTIONS = new Set(['CURRENT_TIMESTAMP', 'CURRENT_USER', 'SESSION_USER', 'SYSTEM_USER']);

function isFunctionDefault(value: string): boolean {
  const upper = value.toUpperCase();
  if (NILADIC_FUNCTIONS.has(upper)) return true;
  // A bare call like GETDATE() or NEWID() — case-insensitive, so "getdate()" isn't
  // mistaken for a text literal and quoted (which fails conversion on first use).
  return /^[A-Z_][A-Z0-9_]*\([^'"]*\)$/.test(upper);
}

type DefaultFamily = 'bit' | 'numeric' | 'text' | 'other';

function defaultFamily(type: string): DefaultFamily {
  const upper = type.toUpperCase();
  if (upper.startsWith('BIT')) return 'bit';
  if (/^(INT|BIGINT|SMALLINT|TINYINT|DECIMAL|NUMERIC|FLOAT|REAL|MONEY|SMALLMONEY)/.test(upper)) return 'numeric';
  if (/^(N?VARCHAR|N?CHAR|N?TEXT)/.test(upper)) return 'text';
  return 'other';
}

/** Formats a column's default so it matches its declared type instead of just guessing from the
 *  literal's shape — e.g. 'true'/'false' on a BIT column, or a numeric-looking default meant as
 *  text (e.g. '007'), previously slipped through unquoted/mis-typed and only failed at runtime. */
function formatDefault(value: string, type: string): string {
  if (isFunctionDefault(value)) return value;

  const family = defaultFamily(type);
  const quoted = `'${value.replace(/'/g, "''")}'`;

  if (family === 'bit') {
    const lower = value.toLowerCase();
    if (lower === 'true') return '1';
    if (lower === 'false') return '0';
    if (value === '0' || value === '1') return value;
    return quoted;
  }
  if (family === 'text') return quoted;
  // Numbers, dates and everything else: a numeric constant passes through as-is, anything else
  // (including date literals like '2024-01-01') needs quotes for SQL Server to parse it.
  return /^-?\d+(\.\d+)?$/.test(value) ? value : quoted;
}

/** Catches precision/scale/length mistakes that SQL Server only rejects at CREATE TABLE time
 *  (e.g. TIME(9), DECIMAL(5,10)) or a typo that isn't even a number (e.g. TIME(o)). */
function validateTypeParam(name: string, param: string): string | null {
  switch (name) {
    case 'TIME':
    case 'DATETIME2':
    case 'DATETIMEOFFSET':
      return checkWholeNumber(name, param, 0, 7);
    case 'FLOAT':
      return checkWholeNumber(name, param, 1, 53);
    case 'DECIMAL':
    case 'NUMERIC':
      return checkPrecisionScale(name, param, 38);
    case 'VARCHAR':
    case 'NVARCHAR':
    case 'VARBINARY':
      if (/^max$/i.test(param)) return null;
      return /^\d+$/.test(param) && Number(param) >= 1 ? null : `${name}(n) requires a positive whole number or MAX`;
    case 'CHAR':
    case 'NCHAR':
    case 'BINARY':
      return /^\d+$/.test(param) && Number(param) >= 1 ? null : `${name}(n) requires a positive whole number`;
    default:
      return null;
  }
}

export const sqlserver: Dialect = {
  id: 'sqlserver',
  label: 'SQL Server',
  productName: 'Microsoft SQL Server',
  sqlLabel: 'T-SQL',
  dbmlName: 'SQL Server',
  dbmlPattern: /sql ?server|mssql/i,

  defaultSchema: 'dbo',

  baseTypes: [
    'INT', 'BIGINT', 'SMALLINT', 'TINYINT', 'BIT',
    'DECIMAL', 'NUMERIC', 'MONEY', 'SMALLMONEY', 'FLOAT', 'REAL',
    'NVARCHAR', 'VARCHAR', 'CHAR', 'NCHAR',
    'DATE', 'TIME', 'DATETIME', 'DATETIME2', 'SMALLDATETIME', 'DATETIMEOFFSET',
    'UNIQUEIDENTIFIER', 'XML', 'VARBINARY', 'BINARY',
    'TEXT', 'NTEXT', 'IMAGE', 'SQL_VARIANT', 'HIERARCHYID', 'GEOMETRY', 'GEOGRAPHY',
  ],
  otherTypes: [
    'INTEGER', 'DEC', 'DOUBLE PRECISION', 'CHARACTER', 'CHARACTER VARYING',
    'ROWVERSION', 'TIMESTAMP', 'SYSNAME', 'JSON', 'VECTOR',
  ],
  families: {
    numeric: [...INTEGER_TYPES, 'INTEGER', 'DECIMAL', 'DEC', 'NUMERIC', 'FLOAT', 'DOUBLE PRECISION', 'REAL', 'MONEY', 'SMALLMONEY', 'BIT'],
    text: ['VARCHAR', 'NVARCHAR', 'CHAR', 'NCHAR', 'TEXT', 'NTEXT', 'CHARACTER', 'CHARACTER VARYING', 'SYSNAME'],
    date: ['DATE', 'DATETIME', 'DATETIME2', 'SMALLDATETIME', 'DATETIMEOFFSET', 'TIME'],
    boolean: [],
  },
  paramTypes: [
    'NVARCHAR', 'VARCHAR', 'CHAR', 'NCHAR',
    'DECIMAL', 'NUMERIC', 'FLOAT',
    'VARBINARY', 'BINARY',
    'TIME', 'DATETIME2', 'DATETIMEOFFSET',
  ],
  validateTypeParam,
  // SQL Server only allows IDENTITY on an integer column.
  autoIncrementTypes: [...INTEGER_TYPES, 'INTEGER'],
  defaultColumnType: 'NVARCHAR(255)',
  idColumnType: 'INT',

  nowPattern: /getdate|sysdatetime|current_timestamp/i,
  nowSuggestion: 'GETDATE()',
  rejectsMultipleCascadePaths: true,
  setNullOnNotNull: 'SQL Server accepts the constraint but fails the first time a parent row is deleted/updated.',

  headerTagline: 'Visual SQL Server Modeler',
  quoteIdentifier: (name) => `[${name}]`,
  prologue: ['SET QUOTED_IDENTIFIER ON;', 'SET ANSI_NULLS ON;'],
  batchSeparator: 'GO',
  autoIncrementClause: 'IDENTITY(1,1)',
  isExpressionDefault: isFunctionDefault,
  formatDefault,
  indexForeignKeys: true,
};
