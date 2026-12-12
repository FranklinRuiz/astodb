import { useDiagramStore } from '@/store/diagram-store';
import { getDialect, type Dialect } from '@/utils/dialects';

/** Dialect of the active diagram's database. */
export function useDialect(): Dialect {
  const databaseType = useDiagramStore((s) => s.diagrams.find((d) => d.id === s.activeDiagramId)?.databaseType);
  return getDialect({ databaseType });
}
