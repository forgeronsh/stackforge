/// <reference lib="dom" />
/*
 * `@stackforge/sdk/pages`: what runs in the browser. The build bundles every page of the app
 * (`modules/<module>/ui/pages/*.page.tsx`) with a generated entry that calls {@link mountPages};
 * the runtime serves that bundle with the index.html the build writes. Client pages only in
 * phase 2: the server sends the same index.html for every page path and React draws the page.
 *
 * A page reaches data only through the app's queries and actions ({@link useQuery},
 * {@link useAction}), never through tables (SF1007): the access checks stay on the server.
 */

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";

import type { PageDefinition } from "../declarations.ts";
import { action, query, type InputOf, type ResultOf } from "./client.ts";
import { withBase, withoutBase } from "./base.ts";
import { compile, match } from "./router.ts";
import { Shell } from "./shell.ts";

export { ApiError, action, query, type InputOf, type ResultOf, type Wire } from "./client.ts";
export { href } from "./router.ts";
export {
  AppMark,
  LauncherPanel,
  Shell,
  ShellBar,
  loadLauncher,
  useLauncher,
  type Launcher,
  type LauncherApp,
} from "./shell.ts";

/** What a page component receives. */
export interface PageProps<P = Record<string, string>> {
  /** The params of its path (`/notes/:id`), checked by its `params` schema when it has one. */
  params: P;
  search: URLSearchParams;
}

interface Current {
  page: PageDefinition | undefined;
  params: Record<string, unknown>;
  pathname: string;
  search: URLSearchParams;
}

const CurrentContext = createContext<Current | null>(null);

// The location, as a store React subscribes to.

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

const snapshot = (): string => withoutBase(window.location.pathname) + window.location.search;

/** Opens another page of the app without reloading. */
export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (options.replace) window.history.replaceState(null, "", withBase(to));
  else window.history.pushState(null, "", withBase(to));
  for (const listener of listeners) listener();
  window.scrollTo(0, 0);
}

/** A link to a page of the app: a plain `<a>`, opened without reload on a plain click. */
export function Link(props: {
  to: string;
  children?: ReactNode;
  className?: string;
  replace?: boolean;
  /** `page` marks the link to the page shown. */
  "aria-current"?: "page";
}): ReactNode {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    navigate(props.to, props.replace ? { replace: true } : {});
  };
  return createElement(
    "a",
    {
      href: withBase(props.to),
      onClick,
      ...(props.className ? { className: props.className } : {}),
      ...(props["aria-current"] ? { "aria-current": props["aria-current"] } : {}),
    },
    props.children,
  );
}

/** The params of the page shown. */
export function useParams<P = Record<string, string>>(): P {
  return (useContext(CurrentContext)?.params ?? {}) as P;
}

/** The pathname and query string of the page shown. */
export function useLocation(): { pathname: string; search: URLSearchParams } {
  const current = useContext(CurrentContext);
  return { pathname: current?.pathname ?? "/", search: current?.search ?? new URLSearchParams() };
}

// Queries and actions.

/** Fired after every action that succeeded: the queries on screen read again. */
const changes = new EventTarget();

export interface QueryState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  /** Reads again, keeping the data shown meanwhile. */
  refresh: () => void;
}

/**
 * Runs a query and keeps its result; it reads again when its input changes and after any action
 * of the page succeeds. Types come from the declaration, imported as a type only:
 * `useQuery<typeof listGreetings>("greetings.list", { limit: 10 })`.
 */
export function useQuery<D = unknown>(name: string, input?: InputOf<D>): QueryState<ResultOf<D>> {
  const key = JSON.stringify(input ?? null);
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
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    query<D>(name, JSON.parse(key) ?? undefined, { signal: controller.signal }).then(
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

export interface ActionState<D> {
  /** Runs the action; rejects with an `ApiError` the page may show. */
  run: (input?: InputOf<D>) => Promise<ResultOf<D>>;
  pending: boolean;
  error: Error | undefined;
}

/** An action to run from a page: `const say = useAction<typeof sayHello>("greetings.sayHello")`. */
export function useAction<D = unknown>(name: string): ActionState<D> {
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
        const result = await action<D>(name, input);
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

const asError = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));

// The app.

export interface PagesOptions {
  pages: ReadonlyArray<PageDefinition>;
  /** What a path no page declares shows. */
  notFound?: ComponentType<{ pathname: string }>;
  /** `false` leaves `#sf-shell` empty: no shared bar above the pages. */
  shell?: boolean;
}

function DefaultNotFound(props: { pathname: string }): ReactNode {
  return createElement(
    "main",
    { "data-stackforge-not-found": "" },
    createElement("h1", null, "Page not found"),
    createElement("p", null, `Nothing at ${props.pathname}.`),
    createElement(Link, { to: "/" }, "Back to the first page"),
  );
}

/**
 * Every page of the app behind one router. `location` is for rendering without a browser
 * (tests); in the browser the address bar drives it.
 */
export function Pages(props: PagesOptions & { location?: string; title?: string }): ReactNode {
  const routes = useMemo(
    () => compile(props.pages.map((page) => ({ path: page.options.path, value: page }))),
    [props.pages],
  );
  const server = (): string => props.location ?? "/";
  const location = useSyncExternalStore(
    typeof window === "undefined" ? () => () => {} : subscribe,
    typeof window === "undefined" ? server : snapshot,
    server,
  );
  const url = new URL(location, "http://app.invalid");
  const found = match(routes, url.pathname);
  const page = found?.route.value;
  let params: Record<string, unknown> | undefined = found?.params;
  const schema = page?.options.params;
  if (page && schema) {
    const parsed = schema.safeParse(found?.params);
    params = parsed.success ? (parsed.data as Record<string, unknown>) : undefined;
  }

  useEffect(() => {
    if (typeof document === "undefined" || props.title === undefined) return;
    document.title = page && params ? `${page.options.title} · ${props.title}` : props.title;
  }, [page, params, props.title]);

  const current: Current = {
    page: params ? page : undefined,
    params: params ?? {},
    pathname: url.pathname,
    search: url.searchParams,
  };
  const body =
    page && params
      ? createElement(page.component as ComponentType<PageProps<unknown>>, {
          params,
          search: url.searchParams,
        })
      : createElement(props.notFound ?? DefaultNotFound, { pathname: url.pathname });
  return createElement(CurrentContext.Provider, { value: current }, body);
}

/**
 * Draws the app's pages in `#sf-root` of the index.html the build writes, and the shared bar
 * (the launcher, the person's menu) in `#sf-shell` above it, unless `shell` is `false`.
 */
export function mountPages(options: PagesOptions): void {
  const root = document.getElementById("sf-root") ?? document.body;
  const title = document.title;
  const bar = document.getElementById("sf-shell");
  if (bar && options.shell !== false) createRoot(bar).render(createElement(Shell));
  createRoot(root).render(createElement(Pages, { ...options, title }));
}
