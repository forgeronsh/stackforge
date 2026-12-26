// What the person just changed, drawn at once over what the server last said: a card stays where
// it was dropped while the move is written. A patch goes away with the answer that holds it.
export interface Patch {
  ids: ReadonlySet<string>;
  /** The fields that change. */
  set?: Readonly<Record<string, unknown>>;
  /** Moved above this one, or to the end when null. */
  before?: string | null;
  gone?: boolean;
}

interface Item {
  id: string;
}

function one<T extends Item>(rows: readonly T[], patch: Patch): readonly T[] {
  if (!rows.some((row) => patch.ids.has(row.id))) return rows;
  if (patch.gone) return rows.filter((row) => !patch.ids.has(row.id));
  const changed = rows.map((row) => (patch.ids.has(row.id) ? { ...row, ...patch.set } : row));
  if (patch.before === undefined) return changed;
  const moved = changed.filter((row) => patch.ids.has(row.id));
  const rest = changed.filter((row) => !patch.ids.has(row.id));
  const at = rest.findIndex((row) => row.id === patch.before);
  return at < 0 ? [...rest, ...moved] : [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

/** The rows as the person left them. */
export const patched = <T extends Item>(rows: readonly T[], patches: readonly Patch[]): T[] =>
  patches.reduce<readonly T[]>((now, patch) => one(now, patch), rows) as T[];
