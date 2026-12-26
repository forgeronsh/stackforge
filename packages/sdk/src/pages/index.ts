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
import { createHooks } from "../hooks.ts";
import { membersOf, realtime, type PresenceMember, type RealtimeFrame } from "./realtime.ts";
import { action, query } from "./client.ts";
import {
  connectSharedText,
  type SharedTextConnection,
  type SharedTextState,
} from "./shared-text.ts";
import { withBase, withoutBase } from "./base.ts";
import { compile, match } from "./router.ts";
import { Shell } from "./shell.ts";
import { applyTheme } from "./theme.ts";

export { withBase } from "./base.ts";
export { ApiError, action, query, type InputOf, type ResultOf, type Wire } from "./client.ts";
export { usePush, type PushState } from "./push.ts";
export { href } from "./router.ts";
export {
  shortTime,
  useNotifications,
  type AppNotification,
  type NotificationGroup,
  type NotificationsState,
} from "./notifications.ts";
export { useTheme, type Theme } from "./theme.ts";
export { uploadFile, type UploadFileOptions, type UploadProgress } from "./upload.ts";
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

export type { ActionState, LiveChannel, QueryOptions, QueryState } from "../hooks.ts";
export {
  RealtimeConnection,
  realtime,
  type PresenceMember,
  type RealtimeFrame,
  type Where,
} from "./realtime.ts";

const hooks = createHooks({
  query: (name, input, init) => query(name, input, init),
  action: (name, input) => action(name, input),
  live: (where, changed) =>
    realtime().subscribe(where, (frame) => {
      if (frame.t === "message" || frame.t === "joined") changed();
    }),
});

/**
 * Runs a query and keeps its result; it reads again when its input changes and after any action
 * of the page succeeds. Types come from the declaration, imported as a type only:
 * `useQuery<typeof listGreetings>("greetings.list", { limit: 10 })`. With `{ live: "issues" }`
 * it also reads again on each message of that realtime channel, whoever changed the data.
 */
export const useQuery = hooks.useQuery;

/** An action to run from a page: `const say = useAction<typeof sayHello>("greetings.sayHello")`. */
export const useAction = hooks.useAction;

// Realtime.

/**
 * Listens to a realtime channel the app declares, or one instance of it (`key`) while the
 * component is shown: `useChannel("issue", key, (m) => ...)`. `m.from` is who sent it, as the
 * host says (`null`: the app). Returns `send`, for a channel whose `send` lets this person.
 */
export function useChannel(
  channel: string,
  key: string | undefined,
  onMessage: (message: Extract<RealtimeFrame, { t: "message" }>) => void,
): { send: (event: string, data?: unknown) => void } {
  const handler = useRef(onMessage);
  handler.current = onMessage;
  useEffect(
    () =>
      realtime().subscribe(key === undefined ? { channel } : { channel, key }, (frame) => {
        if (frame.t === "message") handler.current(frame);
      }),
    [channel, key],
  );
  return useMemo(
    () => ({
      send: (event: string, data: unknown = null) =>
        realtime().send(key === undefined ? { channel } : { channel, key }, event, data as never),
    }),
    [channel, key],
  );
}

/**
 * Shows this person present on a presence channel while the component is shown, with a small
 * state of their own (`{ typing: true }`, 1 KB of JSON at most), and returns everyone present:
 * one entry per person, this one included.
 */
export function usePresence(
  channel: string,
  key: string | undefined,
  state: unknown = {},
): PresenceMember[] {
  const [members, setMembers] = useState<PresenceMember[]>([]);
  const json = JSON.stringify(state ?? {});
  const first = useRef(json);
  useEffect(() => {
    const where = key === undefined ? { channel } : { channel, key };
    const stop = realtime().subscribe(
      where,
      (frame) => {
        const found = membersOf(frame);
        if (found !== undefined) setMembers(found);
      },
      JSON.parse(first.current),
    );
    return () => {
      stop();
      setMembers([]);
    };
  }, [channel, key]);
  useEffect(() => {
    if (json === first.current) return;
    first.current = json;
    realtime().setPresence(key === undefined ? { channel } : { channel, key }, JSON.parse(json));
  }, [channel, key, json]);
  return members;
}

// Shared texts.

export type { SharedTextState, SharedTextStatus } from "./shared-text.ts";

export interface OpenText extends SharedTextState {
  /** The text (Yjs), for the editor; `null` until it was read once. */
  doc: SharedTextConnection["doc"] | null;
  /** What Tiptap's CollaborationCaret takes, to show everyone's cursor. */
  provider: Pick<SharedTextConnection, "awareness"> | null;
}

const NOT_OPEN: OpenText = {
  status: "loading",
  write: false,
  people: [],
  error: undefined,
  doc: null,
  provider: null,
};

/**
 * Opens a `sharedText()` of the app while the component is shown, with those who have it open:
 * `const body = useSharedText("pages.body", page.id)`. Give `body.doc` to an editor for Yjs once it
 * is there, and let the person type when `body.write`. What is written is saved by itself.
 */
export function useSharedText(name: string, id: string): OpenText {
  const [open, setOpen] = useState<{ of: string; state: OpenText }>();
  const of = `${name}/${id}`;
  useEffect(() => {
    let connection: SharedTextConnection | undefined;
    const show = (state: SharedTextState) => {
      if (connection === undefined) return;
      const shown =
        state.status === "loading" ? NOT_OPEN : { doc: connection.doc, provider: connection };
      setOpen({ of, state: { ...shown, ...state } as OpenText });
    };
    connection = connectSharedText(name, id, show);
    return () => connection.close();
  }, [name, id, of]);
  // Another text was asked for since: what is open is not this one.
  return open?.of === of ? open.state : NOT_OPEN;
}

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
  applyTheme();
  const root = document.getElementById("sf-root") ?? document.body;
  const title = document.title;
  const bar = document.getElementById("sf-shell");
  if (bar && options.shell !== false) createRoot(bar).render(createElement(Shell));
  createRoot(root).render(createElement(Pages, { ...options, title }));
}
