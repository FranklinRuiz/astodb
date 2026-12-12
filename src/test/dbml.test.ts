import { describe, expect, it } from 'vitest';
import type { Diagram } from '@/types';
import { generateDBML, parseDBMLToDiagram } from '@/utils/dbml';
import { diagramWith, loadLibrary } from './samples';

/** What DBML carries of a diagram, without ids or positions. */
const summary = (d: Diagram) => ({
  tables: d.nodes.map(({ data: { table } }) => ({
    name: table.name,
    schema: table.schema,
    comment: table.comment || undefined,
    columns: table.columns.map((c) => [c.name, c.type, c.isNullable, c.isPrimaryKey, c.isAutoIncrement, c.defaultValue || undefined, c.comment || undefined]),
  })),
  relations: d.edges.map((e) => {
    const find = (tableId: string, columnId?: string) => {
      const { table } = d.nodes.find((n) => n.id === tableId)!.data;
      return `${table.name}.${table.columns.find((c) => c.id === columnId)!.name}`;
    };
    const action = (a?: string) => (!a || a === 'RESTRICT' ? 'NO ACTION' : a);
    return [find(e.source, e.data?.sourceColumnId), find(e.target, e.data?.targetColumnId), action(e.data?.onDelete), action(e.data?.onUpdate)];
  }),
});

it('round-trips a SQL Server diagram', () => {
  const diagram = loadLibrary();
  const dbml = generateDBML(diagram);
  expect(dbml).toContain("database_type: 'SQL Server'");
  expect(summary(parseDBMLToDiagram(dbml))).toEqual(summary(diagram));
});

it.each(['postgresql', 'mysql'] as const)('round-trips the database: %s', (db) => {
  const imported = parseDBMLToDiagram(generateDBML(diagramWith(db, { name: 'id', type: 'INT' })));
  expect(imported.databaseType).toBe(db);
  expect(imported.nodes[0].data.table.schema).toBe(db === 'postgresql' ? 'public' : undefined);
});

it('round-trips awkward types, defaults and comments', () => {
  const column = (name: string, type: string, rest = {}) => ({ name, type, isNullable: false, ...rest });
  const diagram = diagramWith(
    'postgresql',
    column('id', 'UUID', { isPrimaryKey: true, isUnique: true, defaultValue: 'gen_random_uuid()' }),
    column('lat', 'DOUBLE PRECISION'),
    column('at', 'TIMESTAMP(3) WITH TIME ZONE', { defaultValue: 'CURRENT_TIMESTAMP' }),
    column('tags', 'TEXT[]', { defaultValue: "'{}'::text[]" }),
    column('data', 'JSONB', { defaultValue: "'{}'::jsonb", comment: 'See https://example.com/{id} [draft], it\'s "raw"' }),
    column('status', 'Order_Status', { defaultValue: "it's, ok" }),
    column('año', 'INTEGER', { comment: 'Table x { not a block' }),
  );
  diagram.nodes[0].data.table.comment = "Pat's table";
  const dbml = generateDBML(diagram);
  expect(dbml).toContain('lat "double precision" [not null]');
  expect(summary(parseDBMLToDiagram(dbml))).toEqual(summary(diagram));
});

describe('import', () => {
  it('defaults to SQL Server and dbo', () => {
    const { databaseType, nodes } = parseDBMLToDiagram('Table users {\n  id int [pk]\n}');
    expect(databaseType).toBeUndefined();
    expect(nodes[0].data.table.schema).toBe('dbo');
  });

  it('accepts bare multi-word types from older exports', () => {
    const { nodes } = parseDBMLToDiagram('Table t {\n  lat double precision [not null]\n}');
    expect(nodes[0].data.table.columns[0]).toMatchObject({ type: 'DOUBLE PRECISION', isNullable: false });
  });

  it('reads composite keys, inline refs and comments', () => {
    const { nodes, edges } = parseDBMLToDiagram(`
      // the users' table
      Table a {
        id int [pk] // key
      }
      Table b {
        x int [ref: > a.id]
        y int
        indexes {
          (y)
          (x, y) [pk]
        }
      }`);
    expect(edges).toHaveLength(1);
    expect(nodes[1].data.table.columns.map((c) => [c.name, c.isPrimaryKey])).toEqual([['x', true], ['y', true]]);
  });
});
