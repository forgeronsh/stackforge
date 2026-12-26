// What waits for the person in all their apps, as the front door gives it (`/_sf/waiting`): the
// approvals a workflow stopped for. An answer cannot be taken back once sent, so one that can be
// undone is held for a moment first; leaving the page sends it at once.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface WaitingItem {
  app: string;
  appName: string;
  icon: string | null;
  run: string;
  step: string;
  workflow: string;
  title: string;
  /** What the app shows with it, by label. */
  show: Record<string, unknown>;
  url: string;
  by: { id: string; name: string | null } | null;
  /** Seconds since the epoch. */
  at: number;
  until: number | null;
  /** How many approvals it takes, and how many it has. */
  need: number;
  approved: number;
  /** Where a yes is signed with a passkey; the list itself takes only a no then. */
  signAt?: string | null;
}

export const keyOf = (item: WaitingItem) => `${item.app}/${item.run}/${item.step}`;

class WaitingError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "WaitingError";
    this.status = status;
  }
}

/** The list, soonest first; null on a server that has none. */
export async function loadWaiting(fetcher: typeof fetch = fetch): Promise<WaitingItem[] | null> {
  const response = await fetcher("/_sf/waiting", {
    headers: { accept: "application/json" },
    credentials: "same-origin",
  });
  if (response.status === 404) return null;
  const body = (await response.json().catch(() => null)) as { waiting?: unknown } | null;
  if (!response.ok || !Array.isArray(body?.waiting))
    throw new WaitingError("The list did not come.", response.status);
  return body.waiting as WaitingItem[];
}

/** Sends an answer. It ends even when the page is left. */
export async function sendAnswer(
  item: WaitingItem,
  answer: { approved: boolean; comment?: string },
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const response = await fetcher(`/_sf/waiting/${encodeURIComponent(item.app)}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "x-stackforge-request": "1",
    },
    credentials: "same-origin",
    keepalive: true,
    body: JSON.stringify({ run: item.run, step: item.step, ...answer }),
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: unknown };
  } | null;
  const message = body?.error?.message;
  throw new WaitingError(
    typeof message === "string" ? message : "The answer did not go through.",
    response.status,
  );
}

/** The line beside a title: what the app shows, how far the approvals are, or who asks. */
export function detailOf(item: WaitingItem): string {
  const shown = Object.values(item.show ?? {})
    .filter((value) => ["string", "number"].includes(typeof value) && value !== "")
    .map(String);
  if (item.need > 1) shown.push(`${item.approved} of ${item.need} approved`);
  if (shown.length > 0) return shown.join(", ");
  return item.by?.name ? `Asked by ${item.by.name}` : item.appName;
}

/** Its deadline in few words, and whether it is close. Both times in seconds. */
export function dueOf(until: number | null, now: number): { text: string; late: boolean } {
  if (until === null) return { text: "", late: false };
  const left = until - now;
  if (left <= 0) return { text: "Late", late: true };
  if (left < 3600) return { text: `in ${Math.max(1, Math.floor(left / 60))} min`, late: true };
  const date = new Date(until * 1000);
  const today = new Date(now * 1000);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const text =
    date.toDateString() === today.toDateString()
      ? "Today"
      : date.toDateString() === tomorrow.toDateString()
        ? "Tomorrow"
        : left < 6 * 86_400
          ? date.toLocaleDateString("en", { weekday: "long" })
          : date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return { text, late: false };
}

/** The sentence under the greeting. */
export function sentenceOf(items: ReadonlyArray<WaitingItem>, now: number): string {
  if (items.length === 0) return "Nothing waits for you.";
  const count = items.length === 1 ? "One thing waits" : `${items.length} things wait`;
  const due = dueOf(items[0]?.until ?? null, now).text;
  if (due === "") return `${count} for you.`;
  const first = items.length === 1 ? "" : "the first ";
  if (due === "Late") return `${count} for you, ${first}already late.`;
  if (due.startsWith("in ")) return `${count} for you, ${first}due ${due}.`;
  return `${count} for you, ${first}for ${/^To/.test(due) ? due.toLowerCase() : due}.`;
}

/** An answer held for a moment: taken back, or sent. Only the first of the two counts. */
interface HeldAnswer {
  undo: () => void;
  send: () => void;
}

export interface WaitingState {
  /** `undefined` while they come, `null` on a server that has none. */
  items: WaitingItem[] | null | undefined;
  error: Error | undefined;
  reload: () => void;
  /** Takes the row away and holds the answer until `send`, or until the page is left. */
  hold: (item: WaitingItem, answer: { approved: boolean; comment?: string }) => HeldAnswer;
}

const AGAIN_MS = 120_000;

/** `refused` hears why an answer was not taken; its row is back by then. */
export function useWaiting(refused: (message: string) => void): WaitingState {
  const [all, setAll] = useState<WaitingItem[] | null | undefined>(undefined);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const held = useRef(new Set<HeldAnswer>());
  const tell = useRef(refused);
  useEffect(() => {
    tell.current = refused;
  });

  const reload = useCallback(() => {
    loadWaiting().then(
      (items) => {
        setError(undefined);
        setAll(items);
      },
      (cause: unknown) => setError(cause instanceof Error ? cause : new Error(String(cause))),
    );
  }, []);

  useEffect(() => {
    const answers = held.current;
    const flush = () => {
      for (const answer of answers) answer.send();
    };
    const seen = () => (document.visibilityState === "visible" ? reload() : flush());
    reload();
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("pagehide", flush);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, AGAIN_MS);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("pagehide", flush);
      clearInterval(timer);
      flush();
    };
  }, [reload]);

  const hold = useCallback<WaitingState["hold"]>(
    (item, answer) => {
      const key = keyOf(item);
      const back = () => setGone((was) => new Set([...was].filter((one) => one !== key)));
      setGone((was) => new Set(was).add(key));
      const one: HeldAnswer = {
        undo: () => {
          if (held.current.delete(one)) back();
        },
        send: () => {
          if (!held.current.delete(one)) return;
          sendAnswer(item, answer).catch((cause: unknown) => {
            tell.current(cause instanceof Error ? cause.message : String(cause));
            // Answered by someone else: the list knows better than this page.
            if (cause instanceof WaitingError && cause.status === 409) reload();
            else back();
          });
        },
      };
      held.current.add(one);
      return one;
    },
    [reload],
  );

  const items = useMemo(() => all && all.filter((item) => !gone.has(keyOf(item))), [all, gone]);
  return { items, error, reload, hold };
}
