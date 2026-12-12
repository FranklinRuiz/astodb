import { beforeEach, describe, expect, it } from 'vitest';
import { useDiagramStore } from '@/store/diagram-store';
import { exportDiagramAsJSON, importDiagramFromJSON } from '@/utils/export';
import { getDialect } from '@/utils/dialects';
import { generateSQL } from '@/utils/sql-generator';
import { libraryText, loadLibrary } from './samples';

const store = () => useDiagramStore.getState();
const active = () => store().getActiveDiagram()!;
const lastTable = () => active().nodes[active().nodes.length - 1].data.table;

beforeEach(() => {
  useDiagramStore.setState({ diagrams: [], activeDiagramId: null, history: { past: [], future: [] } });
  store().loadDiagram(loadLibrary());
});

it('opens a file without databaseType as SQL Server, unchanged', () => {
  expect(active().databaseType).toBeUndefined();
  expect(getDialect(active()).id).toBe('sqlserver');
  expect(exportDiagramAsJSON(active())).toBe(libraryText.replace(/\r\n/g, '\n').trimEnd());
});

it('switching database and back changes no type or schema', () => {
  const nodes = JSON.stringify(active().nodes);
  store().setDatabaseType('postgresql');
  store().setDatabaseType('mysql');
  store().setDatabaseType('sqlserver');
  expect(JSON.stringify(active().nodes)).toBe(nodes);
});

describe('databaseType survives', () => {
  beforeEach(() => store().setDatabaseType('postgresql'));

  it('saving and loading', () => {
    const json = exportDiagramAsJSON(active());
    expect(JSON.parse(json).version).toBe('1.2');
    store().loadDiagram(importDiagramFromJSON(json));
    expect(active().databaseType).toBe('postgresql');
  });

  it('undo and redo', () => {
    store().addTable();
    store().undo();
    expect(active().databaseType).toBe('postgresql');
    store().undo();
    expect(active().databaseType).toBeUndefined();
    store().redo();
    expect(active().databaseType).toBe('postgresql');
  });

  it('duplicating the diagram', () => {
    store().duplicateDiagram(active().id);
    expect(store().diagrams.map((d) => d.databaseType)).toEqual(['postgresql', 'postgresql']);
  });
});

it('creates tables and columns with the defaults of each database', () => {
  for (const [db, schema, id, column] of [
    ['sqlserver', 'dbo', 'INT', 'NVARCHAR(255)'],
    ['postgresql', 'public', 'INTEGER', 'VARCHAR(255)'],
    ['mysql', undefined, 'INT', 'VARCHAR(255)'],
  ] as const) {
    store().setDatabaseType(db);
    store().addTable();
    store().addColumn(lastTable().id);
    expect(lastTable().schema).toBe(schema);
    expect(lastTable().columns.map((c) => c.type)).toEqual([id, column]);
  }
});

it('keeps auto-increment on INTEGER when editing the column', () => {
  store().updateColumn('author', 'a1', { type: 'INTEGER' });
  store().updateColumn('author', 'a1', { name: 'id' });
  expect(active().nodes[0].data.table.columns[0]).toMatchObject({ type: 'INTEGER', isAutoIncrement: true });
});

it('a foreign key to SERIAL is a plain integer', () => {
  store().setDatabaseType('postgresql');
  store().updateColumn('author', 'a1', { type: 'SERIAL' });
  store().createRelationshipBetweenTables('author', 'review');
  const { columns } = lastTable();
  expect(columns[columns.length - 1]).toMatchObject({ type: 'INTEGER', isForeignKey: true });
  expect(generateSQL(active())).not.toContain('SERIAL GENERATED');
});

it('only edits move updatedAt, so opening a diagram never counts as a change', () => {
  const { updatedAt } = active();
  store().onNodesChange([
    { id: 'author', type: 'dimensions', dimensions: { width: 355, height: 200 } },
    { id: 'author', type: 'select', selected: true },
  ]);
  expect(active().updatedAt).toBe(updatedAt);
  store().updateTable('author', { name: 'writers' });
  expect(active().updatedAt).not.toBe(updatedAt);
});
