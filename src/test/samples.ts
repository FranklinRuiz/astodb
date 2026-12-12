import type { Column, DatabaseType, Diagram, RelationEdge } from '@/types';
import { importDiagramFromJSON } from '@/utils/export';
import { createColumn, createDiagram, createRelationEdge, createTable, createTableNode } from '@/utils/factories';
import { getDialect } from '@/utils/dialects';
import libraryText from './fixtures/library.asto?raw';

export { libraryText };
export const loadLibrary = () => importDiagramFromJSON(libraryText);

export const withoutDate = (sql: string) => sql.replace(/\r\n/g, '\n').replace(/^-- Generated: .*$/m, '-- Generated: <date>');

/** A diagram with a single table made of the given columns. */
export function diagramWith(databaseType: DatabaseType, ...columns: Partial<Column>[]): Diagram {
  const dialect = getDialect({ databaseType });
  const table = createTable('items', dialect);
  table.columns = columns.map((c) => createColumn(c, dialect));
  return { ...createDiagram('Test'), databaseType, nodes: [createTableNode(table)] };
}

/** Parent and child tables joined by a relation. */
export function relatedDiagram(
  databaseType: DatabaseType,
  parentType: string,
  childType: string,
  edge: Partial<NonNullable<RelationEdge['data']>> = {},
): Diagram {
  const dialect = getDialect({ databaseType });
  const parent = createTable('parents', dialect);
  parent.columns = [createColumn({ name: 'id', type: parentType, isPrimaryKey: true, isNullable: false })];
  const child = createTable('children', dialect);
  child.columns = [
    createColumn({ name: 'id', type: parentType, isPrimaryKey: true, isNullable: false }),
    createColumn({ name: 'parent_id', type: childType, isForeignKey: true, isNullable: false }),
  ];
  const relation = createRelationEdge(parent.id, parent.columns[0].id, child.id, child.columns[1].id);
  relation.data = { ...relation.data!, ...edge };
  return { ...createDiagram('Test'), databaseType, nodes: [createTableNode(parent), createTableNode(child)], edges: [relation] };
}
