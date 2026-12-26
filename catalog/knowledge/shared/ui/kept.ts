// A query that shows what it answered last time while it reads again: going from one page of the
// app to another never blinks. The input must stay the same while a component is on screen: give
// the component a `key`.
import { useQuery, type QueryOptions, type QueryState } from "@stackforge/sdk/pages";
import { useEffect } from "react";

type InputOf<D> = Parameters<typeof useQuery<D>>[1];
type StateOf<D> = ReturnType<typeof useQuery<D>>;

const last = new Map<string, unknown>();

export function useKept<D>(name: string, input: InputOf<D>, options?: QueryOptions): StateOf<D> {
  const state: QueryState<unknown> = useQuery<D>(name, input, options);
  const key = `${name} ${JSON.stringify(input)}`;
  const { data } = state;
  useEffect(() => {
    if (data !== undefined) last.set(key, data);
  }, [key, data]);
  return { ...state, data: data ?? last.get(key) } as StateOf<D>;
}
