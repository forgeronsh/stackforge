// `useQuery` with a memory: an answer already seen shows at once while it is read again, and an
// answer to an earlier question never shows in place of the new one. Moving between tickets and
// views stays fluid without a page of its own waiting each time.
import {
  query,
  useQuery,
  type InputOf,
  type QueryOptions,
  type ResultOf,
} from "@stackforge/sdk/pages";
import { useRef } from "react";

const seen = new Map<string, unknown>();
const MOST = 200;

const keyOf = (name: string, input: unknown): string => `${name} ${JSON.stringify(input ?? null)}`;

function keep(key: string, data: unknown): void {
  // Kept again at the end: the first of the map is the oldest.
  seen.delete(key);
  seen.set(key, data);
  if (seen.size > MOST) seen.delete(seen.keys().next().value ?? "");
}

export interface Read<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
}

export function useRead<D>(
  name: string,
  input: InputOf<D>,
  options: QueryOptions = {},
): Read<ResultOf<D>> {
  const { data, error, loading } = useQuery<D>(name, input, options);
  const key = keyOf(name, input);
  // A new answer is always the one to the current question: the earlier ones were called off.
  const last = useRef<{ data: ResultOf<D> | undefined; key: string }>({ data: undefined, key });
  if (data !== last.current.data) {
    last.current = { data, key };
    if (data !== undefined) keep(key, data);
  }
  const fresh = last.current.key === key ? last.current.data : undefined;
  return {
    data: fresh ?? (seen.get(key) as ResultOf<D> | undefined),
    error,
    loading: loading || fresh === undefined,
  };
}

/** Reads ahead what the person opens next. Nothing is said when it fails: the page will ask. */
export function readAhead<D>(name: string, input: InputOf<D>): void {
  const key = keyOf(name, input);
  if (seen.has(key)) return;
  query<D>(name, input).then(
    (data) => keep(key, data),
    () => {},
  );
}
