// Lightweight DBML (dbdiagram.io) <-> Diagram converter.
// Supports the subset of DBML that maps onto asto's model: schema.table blocks,
// column attributes (pk, increment, not null, unique, default, note, inline ref),
// composite PK via `indexes { (a, b) [pk] }`, and standalone `Ref:` relationship
// statements with cardinality symbols (`>`, `<`, `-`) and delete/update actions.
// It intentionally does not cover the full DBML grammar (enums, table groups,
// `<>` many-to-many shorthand) since those have no equivalent in the diagram model.
import type { Diagram, Table, Column, RelationEdge, ReferentialAction } from '@/types';
import { APP_NAME } from '@/constants';
import { dialectFromDBML, getDialect, withTypeCase, type Dialect } from '@/utils/dialects';
import { createDiagram, createTable, createTableNode, createColumn, createRelationEdge } from '@/utils/factories';

interface Block {
  header: string;
  body: string;
  start: number;
  end: number;
}

interface PendingRef {
  fromSchema?: string;
  fromTable: string;
  fromColumn: string;
  symbol: string;
  toSchema?: string;
  toTable: string;
  toColumn: string;
  onDelete?: string;
  onUpdate?: string;
}

// Grammar pieces. Text inside quotes can hold anything, so it's always matched as a whole.
const STRING = String.raw`'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|` + '`[^`\\n]*`';
const IDENT = String.raw`(?:"[^"\n]+"|\w+)`;
const PATH = String.raw`${IDENT}(?:\s*\.\s*${IDENT})+`;
const ATTRS = String.raw`\[((?:${STRING}|[^\]'"${'`'}])*)\]`;
// Multi-word types should come quoted, but older exports wrote them bare: double precision.
const TYPE = String.raw`"(?:\\.|[^"\\])*"|[\w.]+(?:[ \t]+\w+)*(?:\([^)]*\))?(?:[ \t]+\w+)*(?:\[\d*\])*`;

const COLUMN_RE = new RegExp(String.raw`^(${IDENT})\s+(${TYPE})\s*(?:${ATTRS})?`);

function stripComments(text: string): string {
  return text.replace(new RegExp(String.raw`${STRING}|//[^\n]*`, 'g'), (m) => (m.startsWith('//') ? '' : m));
}

/** Finds all `keyword ... { ... }` blocks, respecting nested braces. */
function findBlocks(text: string, keyword: string): Block[] {
  // Same text with the quoted parts blanked, so braces and keywords inside them don't count.
  const masked = text.replace(new RegExp(STRING, 'g'), (m) => m[0] + ' '.repeat(m.length - 2) + m[0]);
  const blocks: Block[] = [];
  const re = new RegExp(`\\b${keyword}\\b([^{}]*)\\{`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked))) {
    const bodyStart = re.lastIndex;
    let depth = 1;
    let i = bodyStart;
    while (i < masked.length && depth > 0) {
      if (masked[i] === '{') depth++;
      else if (masked[i] === '}') depth--;
      i++;
    }
    blocks.push({
      header: text.slice(m.index + keyword.length, bodyStart - 1).trim(),
      body: text.slice(bodyStart, i - 1),
      start: m.index,
      end: i,
    });
    re.lastIndex = i;
  }
  return blocks;
}

function removeBlocks(text: string, blocks: Block[]): string {
  return [...blocks].sort((a, b) => b.start - a.start).reduce((t, b) => t.slice(0, b.start) + t.slice(b.end), text);
}

function quoteString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n')}'`;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  const quote = trimmed[0];
  if (trimmed.length < 2 || !trimmed.endsWith(quote)) return trimmed;
  if (quote === '`') return trimmed.slice(1, -1);
  if (quote === "'" || quote === '"') {
    return trimmed.slice(1, -1).replace(/\\(.)/g, (_, ch: string) => (ch === 'n' ? '\n' : ch));
  }
  return trimmed;
}

/** Splits a bracket attribute list on top-level commas, ignoring commas inside quotes. */
function splitAttrs(raw: string): string[] {
  const attrs: string[] = [];
  let current = '';
  let inQuote: string | null = null;
  let escaped = false;
  for (const ch of raw) {
    if (inQuote) {
      current += ch;
      if (escaped) escaped = false;
      else if (ch === '\\' && inQuote !== '`') escaped = true;
      else if (ch === inQuote) inQuote = null;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      inQuote = ch;
      current += ch;
    } else if (ch === ',') {
      attrs.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) attrs.push(current.trim());
  return attrs.filter(Boolean);
}

/** Splits `schema.table` or `"my schema"."my table"` into its names. */
function splitPath(token: string): string[] {
  return (token.match(/"[^"]+"|\w+/g) ?? []).map((part) => part.replace(/"/g, ''));
}

function toSchemaTable(parts: string[], dialect: Dialect): { schema?: string; table: string } {
  const table = parts[parts.length - 1];
  return { schema: parts.slice(0, -1).join('.') || dialect.defaultSchema, table };
}

function toColumnRef(token: string, dialect: Dialect): { schema?: string; table: string; column: string } {
  const parts = splitPath(token);
  const column = parts.pop()!;
  return { ...toSchemaTable(parts, dialect), column };
}

const tableKey = (schema: string | undefined, table: string) => `${schema ?? ''}.${table}`.toLowerCase();

const DBML_TO_ACTION: Record<string, ReferentialAction> = {
  cascade: 'CASCADE',
  'set null': 'SET NULL',
  'set default': 'SET DEFAULT',
  'no action': 'NO ACTION',
  restrict: 'NO ACTION',
};

function parseOptions(raw?: string): { onDelete?: string; onUpdate?: string } {
  if (!raw) return {};
  const result: { onDelete?: string; onUpdate?: string } = {};
  for (const attr of splitAttrs(raw)) {
    const [key, ...rest] = attr.split(':');
    const value = rest.join(':').trim().toLowerCase();
    if (key.trim().toLowerCase() === 'delete') result.onDelete = value;
    if (key.trim().toLowerCase() === 'update') result.onUpdate = value;
  }
  return result;
}

export class DBMLParseError extends Error {}

export function parseDBMLToDiagram(text: string, diagramName = 'Imported Diagram'): Diagram {
  const clean = stripComments(text);
  const tableBlocks = findBlocks(clean, 'Table');
  if (tableBlocks.length === 0) {
    throw new DBMLParseError('No "Table" blocks found. Paste a valid DBML script.');
  }

  const projectBlocks = findBlocks(clean, 'Project');
  const databaseType = projectBlocks[0]?.body.match(/\bdatabase_type\s*:\s*'([^']*)'/i)?.[1];
  const dialect = dialectFromDBML(databaseType);

  const diagram = createDiagram(diagramName);
  if (databaseType) diagram.databaseType = dialect.id;
  const tables: Table[] = [];
  const tableIndex = new Map<string, string>(); // "schema.table" (lowercase) -> table id
  const pendingRefs: PendingRef[] = [];

  for (const block of tableBlocks) {
    const headerMatch = block.header.match(new RegExp(`^${IDENT}(?:\\s*\\.\\s*${IDENT})*`));
    if (!headerMatch) continue;
    const { schema, table: tableName } = toSchemaTable(splitPath(headerMatch[0]), dialect);

    let body = block.body;

    const compositePk = new Set<string>();
    const indexBlocks = findBlocks(body, 'indexes');
    for (const idxBlock of indexBlocks) {
      for (const idxMatch of idxBlock.body.matchAll(/\(([^)]+)\)\s*\[([^\]]*)\]/g)) {
        if (!/\bpk\b/i.test(idxMatch[2])) continue;
        idxMatch[1].split(',').forEach((c) => compositePk.add(c.trim().replace(/"/g, '')));
      }
    }
    body = removeBlocks(body, indexBlocks);

    // Only on a line of its own: `note: '…'` inside a column's brackets belongs to the column.
    const noteMatch = body.match(new RegExp(String.raw`^\s*Note\s*:\s*(${STRING})`, 'im'));
    const tableComment = noteMatch ? unquote(noteMatch[1]) : undefined;
    if (noteMatch) body = body.replace(noteMatch[0], () => '');

    const table = createTable(tableName, dialect);
    table.schema = schema;
    table.comment = tableComment;
    table.columns = [];

    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const colMatch = line.match(COLUMN_RE);
      if (!colMatch) continue;
      const [, nameToken, typeToken, attrsRaw] = colMatch;
      const colName = nameToken.replace(/"/g, '');

      const column: Column = createColumn({ name: colName, type: withTypeCase(unquote(typeToken), 'upper'), isNullable: true });

      for (const attr of splitAttrs(attrsRaw ?? '')) {
        const [rawKey, ...rest] = attr.split(':');
        const key = rawKey.trim().toLowerCase();
        const value = rest.join(':').trim();
        if (key === 'pk' || key === 'primary key') column.isPrimaryKey = true;
        else if (key === 'increment') column.isAutoIncrement = true;
        else if (key === 'not null') column.isNullable = false;
        else if (key === 'null') column.isNullable = true;
        else if (key === 'unique') column.isUnique = true;
        else if (key === 'note') column.comment = unquote(value);
        else if (key === 'default') column.defaultValue = unquote(value);
        else if (key === 'ref') {
          const refMatch = value.match(new RegExp(`^(<>|>|<|-)\\s*(${PATH})$`));
          if (refMatch) {
            const target = toColumnRef(refMatch[2], dialect);
            pendingRefs.push({
              fromSchema: schema, fromTable: tableName, fromColumn: colName,
              symbol: refMatch[1],
              toSchema: target.schema, toTable: target.table, toColumn: target.column,
            });
          }
        }
      }

      if (compositePk.has(colName)) column.isPrimaryKey = true;
      if (column.isPrimaryKey) { column.isNullable = false; column.isUnique = true; }

      table.columns.push(column);
    }

    if (table.columns.length === 0) {
      throw new DBMLParseError(`Table "${tableName}" has no recognizable columns.`);
    }

    tables.push(table);
    tableIndex.set(tableKey(schema, tableName), table.id);
  }

  // Standalone `Ref: schema.table.col > schema.table.col [delete: x, update: y]` statements
  const outsideBlocks = removeBlocks(clean, [...tableBlocks, ...projectBlocks]);
  const refRe = new RegExp(String.raw`\bRef\b(?:\s+${IDENT})?\s*:\s*(${PATH})\s*(<>|>|<|-)\s*(${PATH})(?:\s*${ATTRS})?`, 'g');
  for (const [, leftToken, symbol, rightToken, options] of outsideBlocks.matchAll(refRe)) {
    const left = toColumnRef(leftToken, dialect);
    const right = toColumnRef(rightToken, dialect);
    const { onDelete, onUpdate } = parseOptions(options);
    pendingRefs.push({
      fromSchema: left.schema, fromTable: left.table, fromColumn: left.column,
      symbol,
      toSchema: right.schema, toTable: right.table, toColumn: right.column,
      onDelete, onUpdate,
    });
  }

  const findColumn = (tableId: string, columnName: string): Column | undefined =>
    tables.find((t) => t.id === tableId)?.columns.find((c) => c.name === columnName);

  const edges: RelationEdge[] = [];

  for (const ref of pendingRefs) {
    if (ref.symbol === '<>') continue; // no direct equivalent without a materialized junction table

    const leftTableId = tableIndex.get(tableKey(ref.fromSchema, ref.fromTable));
    const rightTableId = tableIndex.get(tableKey(ref.toSchema, ref.toTable));
    if (!leftTableId || !rightTableId) continue;

    // Normalize so parentId/parentCol = "one" side (PK), childId/childCol = "many"/FK side.
    const isLeftChild = ref.symbol === '>' || ref.symbol === '-';
    const parentTableId = isLeftChild ? rightTableId : leftTableId;
    const parentColName = isLeftChild ? ref.toColumn : ref.fromColumn;
    const childTableId = isLeftChild ? leftTableId : rightTableId;
    const childColName = isLeftChild ? ref.fromColumn : ref.toColumn;

    const parentColumn = findColumn(parentTableId, parentColName);
    const childColumn = findColumn(childTableId, childColName);
    if (!parentColumn || !childColumn) continue;

    childColumn.isForeignKey = true;
    childColumn.references = { tableId: parentTableId, columnId: parentColumn.id };

    const parentTable = tables.find((t) => t.id === parentTableId)!;
    const childTable = tables.find((t) => t.id === childTableId)!;
    const label = `fk_${childTable.name}_${parentTable.name}_${childColumn.name}`;

    edges.push(createRelationEdge(
      parentTableId, parentColumn.id, childTableId, childColumn.id,
      ref.symbol === '-' ? 'one-to-one' : 'one-to-many',
      {
        label,
        foreignKeyName: label,
        onDelete: (ref.onDelete && DBML_TO_ACTION[ref.onDelete]) || 'NO ACTION',
        onUpdate: (ref.onUpdate && DBML_TO_ACTION[ref.onUpdate]) || 'NO ACTION',
      }
    ));
  }

  diagram.nodes = tables.map((table, i) =>
    createTableNode(table, { x: (i % 4) * 360, y: Math.floor(i / 4) * 280 })
  );
  diagram.edges = edges;

  return diagram;
}

function quoteIdent(name: string): string {
  return /^\w+$/.test(name) ? name : `"${name}"`;
}

function tablePath(table: Table): string {
  return table.schema ? `${quoteIdent(table.schema)}.${quoteIdent(table.name)}` : quoteIdent(table.name);
}

/** Types that aren't a single word with a plain parameter go between double quotes. */
function formatType(type: string): string {
  const lower = withTypeCase(type.trim(), 'lower');
  return /^\w+(\([\w ,]*\))?$/.test(lower) ? lower : `"${lower.replace(/(["\\])/g, '\\$1')}"`;
}

function formatDefault(value: string, dialect: Dialect): string {
  if (/^-?\d+(\.\d+)?$/.test(value)) return value;
  if (/^(true|false|null)$/i.test(value)) return value.toLowerCase();
  if ((/[()]/.test(value) || dialect.isExpressionDefault(value)) && !/[`\n]/.test(value)) return `\`${value}\``;
  return quoteString(value);
}

const ACTION_TO_DBML: Record<ReferentialAction, string> = {
  CASCADE: 'cascade',
  'SET NULL': 'set null',
  'SET DEFAULT': 'set default',
  'NO ACTION': 'no action',
};

export function generateDBML(diagram: Diagram): string {
  const dialect = getDialect(diagram);
  const lines: string[] = [];
  const tables = diagram.nodes.map((n) => n.data.table);

  lines.push(`Project ${quoteIdent(diagram.name.replace(/\s+/g, '_'))} {`);
  lines.push(`  database_type: '${dialect.dbmlName}'`);
  lines.push(`  Note: 'Generated by ${APP_NAME}'`);
  lines.push(`}`);
  lines.push('');

  for (const table of tables) {
    lines.push(`Table ${tablePath(table)} {`);

    const pkCols = table.columns.filter((c) => c.isPrimaryKey);
    const isComposite = pkCols.length > 1;

    for (const col of table.columns) {
      const attrs: string[] = [];
      if (col.isPrimaryKey && !isComposite) attrs.push('pk');
      if (col.isAutoIncrement) attrs.push('increment');
      if (!col.isNullable && !col.isPrimaryKey) attrs.push('not null');
      if (col.isUnique && !col.isPrimaryKey) attrs.push('unique');
      if (col.defaultValue) attrs.push(`default: ${formatDefault(col.defaultValue.trim(), dialect)}`);
      if (col.comment) attrs.push(`note: ${quoteString(col.comment)}`);

      const attrStr = attrs.length ? ` [${attrs.join(', ')}]` : '';
      lines.push(`  ${quoteIdent(col.name)} ${formatType(col.type)}${attrStr}`);
    }

    if (isComposite) {
      lines.push('');
      lines.push('  indexes {');
      lines.push(`    (${pkCols.map((c) => quoteIdent(c.name)).join(', ')}) [pk]`);
      lines.push('  }');
    }

    if (table.comment) {
      lines.push('');
      lines.push(`  Note: ${quoteString(table.comment)}`);
    }

    lines.push('}');
    lines.push('');
  }

  const tableMap = new Map(tables.map((t) => [t.id, t]));
  const refLines: string[] = [];
  for (const edge of diagram.edges) {
    if (!edge.data || edge.data.type === 'many-to-many') continue;
    const parentTable = tableMap.get(edge.source);
    const childTable = tableMap.get(edge.target);
    if (!parentTable || !childTable) continue;
    const parentCol = parentTable.columns.find((c) => c.id === edge.data!.sourceColumnId);
    const childCol = childTable.columns.find((c) => c.id === edge.data!.targetColumnId);
    if (!parentCol || !childCol) continue;

    const symbol = edge.data.type === 'one-to-one' ? '-' : '>';
    const onDelete = edge.data.onDelete && edge.data.onDelete !== 'NO ACTION' ? ACTION_TO_DBML[edge.data.onDelete] : undefined;
    const onUpdate = edge.data.onUpdate && edge.data.onUpdate !== 'NO ACTION' ? ACTION_TO_DBML[edge.data.onUpdate] : undefined;
    const options = [onDelete && `delete: ${onDelete}`, onUpdate && `update: ${onUpdate}`].filter(Boolean);
    const optionsStr = options.length ? ` [${options.join(', ')}]` : '';

    refLines.push(`Ref: ${tablePath(childTable)}.${quoteIdent(childCol.name)} ${symbol} ${tablePath(parentTable)}.${quoteIdent(parentCol.name)}${optionsStr}`);
  }

  if (refLines.length > 0) {
    lines.push('// Relationships');
    lines.push(...refLines);
  }

  return lines.join('\n').trimEnd() + '\n';
}
