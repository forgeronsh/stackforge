/// <reference lib="dom" />
/*
 * The person's notifications across every app they may open, as the front door gives them on the
 * address of any app (`GET /_sf/notifications`): what the bell of the workspace and the hub's
 * page of notifications draw.
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import { withBase } from "./base.ts";

const PATH = "/_sf/notifications";

/** One notification, as the front door sends it. */
export interface AppNotification {
  id: number;
  title: string;
  body: string | null;
  /** Seconds since the epoch. */
  created: number;
  read: boolean;
  /** The app that sent it, as the launcher names it. */
  app: string;
  appName: string;
  icon: string | null;
  /** The page it leads to. */
  url: string;
}

interface Inbox {
  unread: number;
  notifications: AppNotification[];
  /** Where the next page starts, when there is one. */
  next: number | null;
}

/** One row: a notification, or several of the same app about the same page. */
export interface NotificationGroup {
  /** The newest one, unread while one of them is. */
  latest: AppNotification;
  ids: number[];
}

/** The rows to draw, newest first: what leads to the same page is one row. */
export function groupNotifications(all: ReadonlyArray<AppNotification>): NotificationGroup[] {
  const groups = new Map<string, NotificationGroup>();
  for (const one of all) {
    // What is read stays apart: a new message never brings back the ones already seen.
    const key = `${one.app}\n${one.url}\n${one.read}`;
    const group = groups.get(key);
    if (group) group.ids.push(one.id);
    else groups.set(key, { latest: one, ids: [one.id] });
  }
  return [...groups.values()];
}

/** When, in few words: "now", "4 min", "3 h", "Tuesday", "12 Dec". `now` in seconds. */
export function shortTime(at: number, now: number): string {
  const seconds = Math.max(0, now - at);
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  const date = new Date(at * 1000);
  if (date.toDateString() === new Date(now * 1000).toDateString())
    return `${Math.floor(seconds / 3600)} h`;
  if (seconds < 6 * 86_400) return date.toLocaleDateString("en", { weekday: "long" });
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** Reads a page of the inbox, from the newest or from `before`. */
export async function loadNotifications(
  before?: number,
  fetcher: typeof fetch = fetch,
): Promise<Inbox> {
  const query = before === undefined ? "" : `?before=${before}`;
  const response = await fetcher(withBase(PATH) + query, {
    headers: { accept: "application/json" },
    credentials: "same-origin",
  });
  if (!response.ok) throw new Error("The notifications did not come.");
  const inbox = (await response.json()) as Partial<Inbox>;
  if (!Array.isArray(inbox.notifications)) throw new Error("The notifications did not come.");
  return {
    unread: inbox.unread ?? 0,
    notifications: inbox.notifications,
    next: inbox.next ?? null,
  };
}

/** Marks notifications read. It ends even when the page is left for the one they lead to. */
export async function markNotificationsRead(
  ids: ReadonlyArray<number> | "all",
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const paths = ids === "all" ? ["read-all"] : ids.map((id) => `${id}/read`);
  const answers = await Promise.all(
    paths.map((path) =>
      fetcher(`${withBase(PATH)}/${path}`, {
        method: "POST",
        headers: { accept: "application/json", "x-stackforge-request": "1" },
        credentials: "same-origin",
        keepalive: true,
      }),
    ),
  );
  if (answers.some((answer) => !answer.ok)) throw new Error("They could not be marked read.");
}

export interface NotificationsState {
  /** `undefined` while they come. */
  groups: NotificationGroup[] | undefined;
  unread: number;
  /** They could not come, or be marked. */
  error: Error | undefined;
  /** Reads the next page, when there is one. */
  more: (() => void) | undefined;
  read: (ids: ReadonlyArray<number> | "all") => void;
}

/** How often a page in sight reads them again. */
const AGAIN_MS = 120_000;

/** The person's notifications, read again when the page comes back in sight. */
export function useNotifications(): NotificationsState {
  const [inbox, setInbox] = useState<Inbox | undefined>(undefined);
  const [error, setError] = useState<Error | undefined>(undefined);

  const reload = useCallback(() => {
    loadNotifications().then(
      (fresh) => {
        setError(undefined);
        setInbox((was) => {
          // The pages read further down stay, under the fresh first one.
          const last = fresh.notifications.at(-1)?.id ?? 0;
          const older = was?.notifications.filter((n) => n.id < last) ?? [];
          return older.length === 0
            ? fresh
            : {
                ...fresh,
                notifications: [...fresh.notifications, ...older],
                next: was?.next ?? null,
              };
        });
      },
      (cause: unknown) => setError(cause instanceof Error ? cause : new Error(String(cause))),
    );
  }, []);

  useEffect(() => {
    const seen = () => {
      if (document.visibilityState === "visible") reload();
    };
    reload();
    document.addEventListener("visibilitychange", seen);
    const timer = setInterval(seen, AGAIN_MS);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      clearInterval(timer);
    };
  }, [reload]);

  const next = inbox?.next ?? null;
  const more = useCallback(() => {
    if (next === null) return;
    loadNotifications(next).then(
      (page) =>
        setInbox((was) =>
          was
            ? {
                ...was,
                notifications: [...was.notifications, ...page.notifications],
                next: page.next,
              }
            : page,
        ),
      (cause: unknown) => setError(cause instanceof Error ? cause : new Error(String(cause))),
    );
  }, [next]);

  const read = useCallback(
    (ids: ReadonlyArray<number> | "all") => {
      // Shown read at once; read again from the server if it refuses.
      setInbox((was) => {
        if (!was) return was;
        const hit = (n: AppNotification) => !n.read && (ids === "all" || ids.includes(n.id));
        const count = was.notifications.filter(hit).length;
        return {
          ...was,
          unread: ids === "all" ? 0 : Math.max(0, was.unread - count),
          notifications: was.notifications.map((n) => (hit(n) ? { ...n, read: true } : n)),
        };
      });
      markNotificationsRead(ids).catch(reload);
    },
    [reload],
  );

  const groups = useMemo(() => inbox && groupNotifications(inbox.notifications), [inbox]);
  return {
    groups,
    unread: inbox?.unread ?? 0,
    error,
    more: next === null ? undefined : more,
    read,
  };
}
