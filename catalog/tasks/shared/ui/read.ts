// A query that remembers its last answer: a page opened again shows at once what it showed
// before, and the fresh answer takes its place when it comes.
import { useQuery, type QueryOptions, type QueryState, type ResultOf } from "@stackforge/sdk/pages";
import { useEffect, useRef } from "react";

const remembered = new Map<string, unknown>();

export function useRead<D>(
  name: string,
  input: Parameters<typeof useQuery<D>>[1],
  options?: QueryOptions,
): QueryState<ResultOf<D>> {
  const found = useQuery<D>(name, input, options);
  const key = `${name} ${JSON.stringify(input)}`;
  // When the input changes, the query keeps the answer to the one before until the next comes.
  const asked = useRef<{ key: string; stale: unknown }>({ key, stale: undefined });
  if (asked.current.key !== key) asked.current = { key, stale: found.data };
  const data = found.data === asked.current.stale ? undefined : found.data;
  useEffect(() => {
    if (data !== undefined) remembered.set(key, data);
  }, [key, data]);
  return { ...found, data: data ?? (remembered.get(key) as ResultOf<D> | undefined) };
}
