import { describe, expect, it } from 'vitest';
import type { DatabaseType, Diagram } from '@/types';
import { createRelationEdge } from '@/utils/factories';
import { validateDiagram } from '@/utils/validation';
import { diagramWith, loadLibrary, relatedDiagram } from './samples';

const ids = (diagram: Diagram) => validateDiagram(diagram).map((i) => i.id).join(' ');
const pk = { name: 'id', isPrimaryKey: true, isNullable: false };

it('accepts a valid SQL Server diagram', () => {
  expect(validateDiagram(loadLibrary())).toEqual([]);
});

describe('created_at default', () => {
  const messages = (databaseType: DatabaseType, defaultValue?: string) =>
    validateDiagram(diagramWith(databaseType, { ...pk, type: 'INT' }, { name: 'created_at', type: 'DATE', defaultValue })).map((i) => i.message);

  it('suggests the function of each database', () => {
    expect(messages('sqlserver')[0]).toContain('GETDATE()');
    for (const db of ['postgresql', 'mysql'] as const) {
      expect(messages(db)[0]).toContain('CURRENT_TIMESTAMP (or now())');
      expect(messages(db)[0]).not.toMatch(/GETDATE|SQL Server/);
    }
  });

  it('accepts the function of each database', () => {
    expect(messages('sqlserver', 'getdate()')).toEqual([]);
    expect(messages('postgresql', 'now()')).toEqual([]);
    expect(messages('postgresql', 'getdate()')).toHaveLength(1);
    expect(messages('mysql', 'CURRENT_TIMESTAMP')).toEqual([]);
  });
});

describe('type compatibility', () => {
  it.each([
    ['postgresql', 'INTEGER', 'INT'],
    ['postgresql', 'SERIAL', 'INTEGER'],
    ['postgresql', 'BIGSERIAL', 'BIGINT'],
    ['postgresql', 'VARCHAR(40)', 'TEXT'],
    ['postgresql', 'UUID', 'uuid'],
    ['sqlserver', 'INT', 'BIGINT'],
    ['mysql', 'INT', 'INT UNSIGNED'],
  ] as const)('%s: %s with %s', (db, a, b) => {
    expect(ids(relatedDiagram(db, a, b))).not.toContain('type-mismatch');
  });

  it.each([
    ['postgresql', 'INTEGER', 'INTERVAL'],
    ['postgresql', 'UUID', 'VARCHAR(36)'],
    ['postgresql', 'TEXT', 'TEXT[]'],
    ['sqlserver', 'INT', 'NVARCHAR(10)'],
  ] as const)('%s: not %s with %s', (db, a, b) => {
    expect(ids(relatedDiagram(db, a, b))).toContain('type-mismatch');
  });
});

it('reports multiple cascade paths only on SQL Server', () => {
  const diagram = relatedDiagram('sqlserver', 'INT', 'INT', { onDelete: 'CASCADE' });
  const [parent, child] = diagram.nodes;
  diagram.edges.push(createRelationEdge(
    parent.id, parent.data.table.columns[0].id, child.id, child.data.table.columns[0].id, 'one-to-many', { onDelete: 'CASCADE' },
  ));
  expect(ids(diagram)).toContain('cascade-multipath');
  expect(ids({ ...diagram, databaseType: 'postgresql' })).not.toContain('cascade-multipath');
});

it('reports SET DEFAULT only on MySQL', () => {
  expect(ids(relatedDiagram('mysql', 'INT', 'INT', { onDelete: 'SET DEFAULT' }))).toContain('set-default');
  expect(ids(relatedDiagram('postgresql', 'INT', 'INT', { onDelete: 'SET DEFAULT' }))).not.toContain('set-default');
});

it('warns once per table about types of another database', () => {
  const diagram = diagramWith('sqlserver', { ...pk, type: 'UUID' }, { type: 'TIMESTAMPTZ', name: 'a' }, { type: 'order_status', name: 'b' });
  const issues = validateDiagram(diagram);
  expect(issues).toHaveLength(1);
  expect(issues[0].severity).toBe('warning');
  expect(issues[0].message).toContain('"id" (UUID), "a" (TIMESTAMPTZ)');
  expect(validateDiagram({ ...diagram, databaseType: 'postgresql' })).toEqual([]);
});

it('never mentions SQL Server on another database', () => {
  for (const db of ['postgresql', 'mysql'] as const) {
    const issues = validateDiagram(relatedDiagram(db, 'INT', 'NVARCHAR(5)', { onDelete: 'SET NULL', onUpdate: 'SET DEFAULT' }));
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) expect(issue.message).not.toMatch(/SQL Server|T-SQL/);
  }
});
