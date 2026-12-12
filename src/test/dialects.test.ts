import { describe, expect, it } from 'vitest';
import { buildType, canAutoIncrement, getDialect, isForeignType, parseType, toEditableType } from '@/utils/dialects';

const sqlserver = getDialect();
const postgresql = getDialect({ databaseType: 'postgresql' });
const mysql = getDialect({ databaseType: 'mysql' });

describe('parseType', () => {
  it.each([
    ['INT', 'INT', '', false],
    ['double precision', 'DOUBLE PRECISION', '', false],
    ['TIMESTAMP(3) WITH TIME ZONE', 'TIMESTAMP WITH TIME ZONE', '3', false],
    ['TIMESTAMP WITH TIME ZONE', 'TIMESTAMP WITH TIME ZONE', '', false],
    ['DECIMAL(10, 2)', 'DECIMAL', '10, 2', false],
    ['TEXT[]', 'TEXT', '', true],
    ['VARCHAR(20)[][]', 'VARCHAR', '20', true],
  ])('%s', (type, name, param, isArray) => {
    expect(parseType(type)).toEqual({ name, param, isArray });
  });
});

describe('type selector', () => {
  it('offers the types of the diagram database', () => {
    for (const type of ['UUID', 'TIMESTAMPTZ', 'BOOLEAN', 'INTEGER', 'DOUBLE PRECISION']) {
      expect(toEditableType(postgresql, type)).toEqual({ base: type, param: '' });
    }
    expect(toEditableType(postgresql, 'VARCHAR(40)')).toEqual({ base: 'VARCHAR', param: '40' });
  });

  it.each(['TEXT[]', 'order_status', 'TIMESTAMP(3) WITH TIME ZONE', 'NVARCHAR(50)', 'INTEGER(4)'])('shows %s as it is', (type) => {
    expect(toEditableType(postgresql, type)).toBeNull();
  });

  it('keeps the parameter only when the new type accepts it', () => {
    expect(buildType(postgresql, 'CHAR', '40')).toBe('CHAR(40)');
    expect(buildType(postgresql, 'TIMESTAMP', '40')).toBe('TIMESTAMP');
    expect(buildType(postgresql, 'UUID', '40')).toBe('UUID');
    expect(buildType(mysql, 'VARCHAR', '')).toBe('VARCHAR(255)');
  });

  it('validates parameters per database', () => {
    expect(sqlserver.validateTypeParam('VARCHAR', 'MAX')).toBeNull();
    expect(postgresql.validateTypeParam('VARCHAR', 'MAX')).not.toBeNull();
    expect(sqlserver.validateTypeParam('TIME', '7')).toBeNull();
    expect(postgresql.validateTypeParam('TIMESTAMP', '7')).not.toBeNull();
    expect(mysql.validateTypeParam('DECIMAL', '65,30')).toBeNull();
    expect(sqlserver.validateTypeParam('DECIMAL', '5,10')).not.toBeNull();
  });
});

it('tells types of another database from user-defined ones', () => {
  expect(isForeignType(sqlserver, 'UUID')).toBe(true);
  expect(isForeignType(sqlserver, 'TEXT[]')).toBe(true);
  expect(isForeignType(postgresql, 'NVARCHAR(255)')).toBe(true);
  expect(isForeignType(postgresql, 'order_status')).toBe(false);
  expect(isForeignType(mysql, 'INT UNSIGNED')).toBe(false);
});

it('recognizes auto-increment types of every database', () => {
  expect(['INT', 'INTEGER', 'BIGINT', 'BIGSERIAL', 'INT UNSIGNED'].every(canAutoIncrement)).toBe(true);
  expect(canAutoIncrement('INTERVAL')).toBe(false);
  expect(canAutoIncrement('UUID')).toBe(false);
});
