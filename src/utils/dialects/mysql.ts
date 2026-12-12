import { checkPrecisionScale, checkWholeNumber, isNumber, isStandardExpression, parseType, typeFamily, typeKey, type Dialect } from './types';

const INTEGER_TYPES = ['INT', 'BIGINT', 'SMALLINT', 'TINYINT', 'MEDIUMINT'];

// These only accept a default written as an expression: DEFAULT ('…').
const EXPRESSION_ONLY_TYPES = ['TEXT', 'TINYTEXT', 'MEDIUMTEXT', 'LONGTEXT', 'BLOB', 'TINYBLOB', 'MEDIUMBLOB', 'LONGBLOB', 'JSON', 'GEOMETRY'];

const NOW = /^(?:CURRENT_TIMESTAMP|LOCALTIMESTAMP|LOCALTIME|NOW)\b(?:\s*\(\d*\))?(?:\s+ON UPDATE\b.*)?$/i;
const LITERAL = /^(?:NULL|[A-Z]?'(?:[^']|'')*'|\(.*\))$/is;

function validateTypeParam(name: string, param: string): string | null {
  switch (name) {
    case 'VARCHAR':
    case 'VARBINARY':
      return checkWholeNumber(name, param, 1, 65_535);
    case 'CHAR':
    case 'BINARY':
    case 'TINYINT':
      return checkWholeNumber(name, param, 1, 255);
    case 'BIT':
      return checkWholeNumber(name, param, 1, 64);
    case 'DECIMAL':
      return checkPrecisionScale(name, param, 65);
    case 'TIME':
    case 'DATETIME':
    case 'TIMESTAMP':
      return checkWholeNumber(name, param, 0, 6);
    default:
      return null;
  }
}

function formatDefault(value: string, type: string): string {
  const key = typeKey(type);
  if (isStandardExpression(value)) {
    // Literals go as they are, and the current time only on the types that take it directly;
    // MySQL wants any other expression between parentheses.
    const direct = (LITERAL.test(value) && !EXPRESSION_ONLY_TYPES.includes(key))
      || /^(NULL|\(.*\))$/is.test(value)
      || (NOW.test(value) && ['DATETIME', 'TIMESTAMP'].includes(key));
    return direct ? value : `(${value})`;
  }

  const quoted = `'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
  if (EXPRESSION_ONLY_TYPES.includes(key)) return `(${quoted})`;
  // TRUE/FALSE are the literals 1/0, so they fit every numeric type (BOOLEAN is TINYINT(1)).
  if (typeFamily(mysql, type) === 'numeric') {
    if (/^(true|false)$/i.test(value)) return value.toUpperCase();
    return isNumber(value) ? value : quoted;
  }
  return parseType(type).name === 'YEAR' && isNumber(value) ? value : quoted;
}

export const mysql: Dialect = {
  id: 'mysql',
  label: 'MySQL / MariaDB',
  productName: 'MySQL / MariaDB',
  sqlLabel: 'SQL',
  dbmlName: 'MySQL',
  dbmlPattern: /mysql|maria/i,

  // In MySQL a "schema" is a whole database, so tables go unqualified by default.
  defaultSchema: undefined,

  baseTypes: [
    ...INTEGER_TYPES, 'BOOLEAN', 'BIT',
    'DECIMAL', 'FLOAT', 'DOUBLE',
    'VARCHAR', 'CHAR', 'TEXT', 'MEDIUMTEXT', 'LONGTEXT',
    'DATE', 'TIME', 'DATETIME', 'TIMESTAMP', 'YEAR',
    'JSON', 'BINARY', 'VARBINARY', 'BLOB', 'MEDIUMBLOB', 'LONGBLOB',
  ],
  otherTypes: [
    'INTEGER', 'NUMERIC', 'DEC', 'FIXED', 'REAL', 'DOUBLE PRECISION', 'BOOL', 'SERIAL',
    'CHARACTER', 'CHARACTER VARYING', 'NCHAR', 'NVARCHAR', 'TINYTEXT', 'TINYBLOB', 'ENUM', 'SET',
    'GEOMETRY', 'POINT', 'LINESTRING', 'POLYGON', 'MULTIPOINT', 'MULTILINESTRING', 'MULTIPOLYGON', 'GEOMETRYCOLLECTION',
  ],
  families: {
    numeric: [...INTEGER_TYPES, 'INTEGER', 'SERIAL', 'BOOLEAN', 'BOOL', 'BIT', 'DECIMAL', 'NUMERIC', 'DEC', 'FIXED', 'FLOAT', 'DOUBLE', 'DOUBLE PRECISION', 'REAL'],
    text: ['VARCHAR', 'CHAR', 'TEXT', 'TINYTEXT', 'MEDIUMTEXT', 'LONGTEXT', 'CHARACTER', 'CHARACTER VARYING', 'NCHAR', 'NVARCHAR'],
    date: ['DATE', 'TIME', 'DATETIME', 'TIMESTAMP'],
    boolean: [],
  },
  paramTypes: ['VARCHAR', 'CHAR', 'DECIMAL', 'BINARY', 'VARBINARY', 'BIT', 'TINYINT', 'TIME', 'DATETIME', 'TIMESTAMP'],
  requiredParams: { VARCHAR: '255', VARBINARY: '255' },
  validateTypeParam,
  autoIncrementTypes: [...INTEGER_TYPES, 'INTEGER'],
  serialTypes: { SERIAL: 'BIGINT UNSIGNED' },
  defaultColumnType: 'VARCHAR(255)',
  idColumnType: 'INT',

  nowPattern: /\bnow\s*\(|current_timestamp|localtime/i,
  nowSuggestion: 'CURRENT_TIMESTAMP (or now())',
  rejectsSetDefault: true,
  setNullOnNotNull: 'MySQL rejects the foreign key when it is created.',

  headerTagline: 'Visual Database Modeler',
  quoteIdentifier: (name) => `\`${name.replace(/`/g, '``')}\``,
  prologue: [],
  autoIncrementClause: 'AUTO_INCREMENT',
  isExpressionDefault: isStandardExpression,
  formatDefault,
  // InnoDB creates the index of a foreign key by itself.
  indexForeignKeys: false,
};
