// A query that shows at once what it read last time, while it reads again: going from one page to
// the next draws nothing empty. Kept in memory, for this page load only.
import { useQuery, type InputOf, type QueryOptions, type QueryState } from "@stackforge/sdk/pages";
import type { ResultOf } from "@stackforge/sdk/pages";
import { useRef } from "react";

const kept = new Map<string, unknown>();

export function useKept<D>(
  name: string,
  input: InputOf<D>,
  options: QueryOptions = {},
): QueryState<ResultOf<D>> {
  const state = useQuery<D>(name, input, options);
  const key = `${name} ${JSON.stringify(input)}`;
  // While another input is read, the hook still holds the answer to the one before.
  const seen = useRef<{ key: string; data: unknown }>({ key, data: undefined });
  if (state.data !== undefined && state.data !== seen.current.data) {
    seen.current = { key, data: state.data };
    kept.set(key, state.data);
  }
  const fresh = seen.current.key === key ? state.data : undefined;
  return { ...state, data: fresh ?? (kept.get(key) as ResultOf<D> | undefined) };
}
