import { useCallback, useEffect, useRef, useState } from "react";

import type { InputOf, ResultOf } from "./pages/client.ts";

/*
 * The two hooks a page and a view share: a query that reads again when its input changes and
 * after any action succeeded, and an action with its pending and error state. A page sends them
 * over `fetch`, a view over the host's `tools/call`; only the transport differs.
 */

export interface Transport {
  query<D = unknown>(
    name: string,
    input: InputOf<D> | undefined,
    init: { signal?: AbortSignal },
  ): Promise<ResultOf<D>>;
  action<D = unknown>(name: string, input: InputOf<D> | undefined): Promise<ResultOf<D>>;
  /**
   * Calls `changed` on each message of a realtime channel, and when the channel is joined again
   * after a lost connection; returns what stops it. Absent: no realtime (a view in a chat).
   */
  live?(where: LiveChannel, changed: () => void): () => void;
}

/** A realtime channel a query follows: its name, or one instance of it. */
export type LiveChannel = { channel: string; key?: string };

export interface QueryOptions {
  /**
   * The realtime channels whose messages make the query read again (`"issues"`, or
   * `{ channel: "issue", key: "OPS-1" }`): the list stays right while others change it.
   */
  live?: string | LiveChannel | ReadonlyArray<string | LiveChannel>;
}

const liveOf = (live: QueryOptions["live"]): LiveChannel[] =>
  (live === undefined ? [] : Array.isArray(live) ? live : [live]).map((l: string | LiveChannel) =>
    typeof l === "string" ? { channel: l } : l,
  );

export interface QueryState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  /** Reads again, keeping the data shown meanwhile. */
  refresh: () => void;
}

export interface ActionState<D> {
  /** Runs the action; rejects with an `ApiError` the page may show. */
  run: (input?: InputOf<D>) => Promise<ResultOf<D>>;
  pending: boolean;
  error: Error | undefined;
}

const asError = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));

export function createHooks(transport: Transport): {
  useQuery<D = unknown>(
    name: string,
    input?: InputOf<D>,
    options?: QueryOptions,
  ): QueryState<ResultOf<D>>;
  useAction<D = unknown>(name: string): ActionState<D>;
} {
  /** Fired after every action that succeeded: the queries on screen read again. */
  const changes = new EventTarget();

  function useQuery<D = unknown>(
    name: string,
    input?: InputOf<D>,
    options: QueryOptions = {},
  ): QueryState<ResultOf<D>> {
    const key = JSON.stringify(input ?? null);
    const live = JSON.stringify(liveOf(options.live));
    const [state, setState] = useState<{ data?: ResultOf<D>; error?: Error; loading: boolean }>({
      loading: true,
    });
    const [tick, setTick] = useState(0);
    const refresh = useCallback(() => setTick((t) => t + 1), []);

    useEffect(() => {
      const onChange = () => refresh();
      changes.addEventListener("change", onChange);
      return () => changes.removeEventListener("change", onChange);
    }, [refresh]);

    useEffect(() => {
      const follow = transport.live;
      if (follow === undefined) return;
      const stops = (JSON.parse(live) as LiveChannel[]).map((where) => follow(where, refresh));
      return () => {
        for (const stop of stops) stop();
      };
    }, [live, refresh]);

    useEffect(() => {
      const controller = new AbortController();
      setState((s) => ({ ...s, loading: true }));
      transport.query<D>(name, JSON.parse(key) ?? undefined, { signal: controller.signal }).then(
        (data) => setState({ data, loading: false }),
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setState((s) => ({ ...s, error: asError(error), loading: false }));
        },
      );
      return () => controller.abort();
    }, [name, key, tick]);

    return { data: state.data, error: state.error, loading: state.loading, refresh };
  }

  function useAction<D = unknown>(name: string): ActionState<D> {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<Error | undefined>(undefined);
    const mounted = useRef(true);
    useEffect(
      () => () => {
        mounted.current = false;
      },
      [],
    );
    const run = useCallback(
      async (input?: InputOf<D>) => {
        setPending(true);
        setError(undefined);
        try {
          const result = await transport.action<D>(name, input);
          changes.dispatchEvent(new Event("change"));
          return result;
        } catch (caught) {
          if (mounted.current) setError(asError(caught));
          throw caught;
        } finally {
          if (mounted.current) setPending(false);
        }
      },
      [name],
    );
    return { run, pending, error };
  }

  return { useQuery, useAction };
}
