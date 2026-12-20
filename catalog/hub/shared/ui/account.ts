// What the hub reads and does on the person's account, through the runtime's front door:
// `/_sf/account` (profile, open sessions, the person's own secrets), the sign-out of a session,
// and setting or removing one of their secrets (never read back). A POST carries
// `x-stackforge-request`, which a page of another site cannot send.
import type { Launcher } from "@stackforge/sdk/pages";

/** One open session of the person. */
interface Session {
  id: string;
  /** The session this page runs in. */
  current: boolean;
  /** How the person last proved who they are: `email_code`, `passkey`, `invitation`… */
  method: string;
  /** Seconds since the epoch. */
  created: number;
  lastUsed: number;
  expires: number;
  /** The apps it has opened, by name. */
  apps: string[];
}

/** A secret an app asks each person for (the Vault): set or not, never its value. */
export interface PersonSecret {
  /** The app's address. */
  app: string;
  appName: string;
  name: string;
  label: string;
  help: string | null;
  /** Why the app asks for it, from its manifest. */
  why: string;
  kind: string | null;
  set: boolean;
  updatedAt: string | null;
}

export interface Account {
  person: Launcher["person"];
  sessions: Session[];
  /** Absent on a runtime older than the Vault. */
  secrets?: PersonSecret[];
}

const REQUEST_HEADER = "x-stackforge-request";

export class AccountError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "AccountError";
    this.status = status;
  }
}

async function check(response: Response): Promise<unknown> {
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: unknown };
  } | null;
  if (!response.ok) {
    const message =
      typeof body?.error?.message === "string"
        ? body.error.message
        : "The account is out of reach.";
    throw new AccountError(message, response.status);
  }
  return body;
}

/** The person and their open sessions, this one first. */
export async function loadAccount(fetcher: typeof fetch = fetch): Promise<Account> {
  const response = await fetcher("/_sf/account", {
    headers: { accept: "application/json" },
    credentials: "same-origin",
  });
  const account = (await check(response)) as Account;
  return {
    ...account,
    sessions: [...account.sessions].sort(
      (a, b) => Number(b.current) - Number(a.current) || b.created - a.created,
    ),
  };
}

async function post(path: string, fetcher: typeof fetch, body?: unknown): Promise<void> {
  const response = await fetcher(path, {
    method: "POST",
    headers: {
      accept: "application/json",
      [REQUEST_HEADER]: "1",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    credentials: "same-origin",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  await check(response);
}

function secretPath(app: string, name: string): string {
  return `/_sf/account/secrets/${encodeURIComponent(app)}/${encodeURIComponent(name)}`;
}

/** Gives (or replaces) one of the person's own secrets for an app. */
export function setOwnSecret(
  app: string,
  name: string,
  value: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  return post(secretPath(app, name), fetcher, { value });
}

/** Removes one of the person's own secrets: the app no longer has it. */
export function deleteOwnSecret(
  app: string,
  name: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  return post(`${secretPath(app, name)}/delete`, fetcher);
}

/** Ends one session of the person's, not the one in use. */
export function signOutSession(id: string, fetcher: typeof fetch = fetch): Promise<void> {
  return post(`/_sf/account/sessions/${encodeURIComponent(id)}/sign-out`, fetcher);
}

/** Ends every session of the person's but the one in use. */
export function signOutOthers(fetcher: typeof fetch = fetch): Promise<void> {
  return post("/_sf/account/sign-out-others", fetcher);
}

/** "Good morning" before noon, "Good afternoon" until 6 pm, then "Good evening". */
export function greeting(hour: number): string {
  if (hour < 5 || hour >= 18) return "Good evening";
  return hour < 12 ? "Good morning" : "Good afternoon";
}

const METHODS: Record<string, string> = {
  email_code: "Code by mail",
  passkey: "Passkey",
  invitation: "Invitation",
  company: "Company sign-in",
};

/** How a session was opened, in words. */
export function methodName(method: string): string {
  return METHODS[method] ?? method;
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
export function ago(at: number, now: number): string {
  const seconds = Math.max(0, now - at);
  if (seconds < 60) return "just now";
  const [value, unit] =
    seconds < 3600
      ? [Math.floor(seconds / 60), "minute"]
      : seconds < 86_400
        ? [Math.floor(seconds / 3600), "hour"]
        : [Math.floor(seconds / 86_400), "day"];
  return `${value} ${unit}${value === 1 ? "" : "s"} ago`;
}
