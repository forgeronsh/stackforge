/// <reference lib="dom" />
/*
 * The person's theme, light or dark, the same in every app of the Organization. The apps live on
 * sibling addresses (`tasks.acme.example`, `hub.acme.example`), which share no storage: the choice
 * is a cookie on the address above them, kept in this app's own storage too for where the browser
 * refuses that cookie. Without a choice, the page follows the system.
 */
import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

const NAME = "sf_theme";
const YEAR_S = 31_536_000;

const isTheme = (value: unknown): value is Theme => value === "light" || value === "dark";

/** The address above the app's, which its siblings share; `null` for a bare name or an IP. */
export function sharedDomain(host: string): string | null {
  const labels = host.split(".");
  return labels.length < 3 || /^[0-9.]+$/.test(host) ? null : labels.slice(1).join(".");
}

/** The theme a `document.cookie` holds. */
export function themeOf(cookies: string): Theme | null {
  for (const cookie of cookies.split(";")) {
    const [name, value] = cookie.trim().split("=");
    if (name === NAME && isTheme(value)) return value;
  }
  return null;
}

function stored(): Theme | null {
  try {
    const value = localStorage.getItem(NAME);
    return isTheme(value) ? value : null;
  } catch {
    return null; // Storage is closed to this page.
  }
}

const system = (): Theme =>
  window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";

/** The theme shown: the one written on the page, else the system's. */
function shown(): Theme {
  const theme = document.documentElement.dataset["theme"];
  return isTheme(theme) ? theme : system();
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", listener);
  return () => {
    listeners.delete(listener);
    media.removeEventListener("change", listener);
  };
}

/** Writes the person's choice on the page, before anything is drawn. */
export function applyTheme(): void {
  const theme = themeOf(document.cookie) ?? stored();
  if (theme) document.documentElement.dataset["theme"] = theme;
}

function setTheme(theme: Theme): void {
  const domain = sharedDomain(location.hostname);
  document.cookie = [
    `${NAME}=${theme}`,
    "Path=/",
    `Max-Age=${YEAR_S}`,
    "SameSite=Lax",
    ...(domain ? [`Domain=${domain}`] : []),
    ...(location.protocol === "https:" ? ["Secure"] : []),
  ].join("; ");
  try {
    localStorage.setItem(NAME, theme);
  } catch {
    // The cookie alone, then.
  }
  document.documentElement.dataset["theme"] = theme;
  for (const listener of listeners) listener();
}

/** The theme of the page and how to change it, in every app of the Organization at once. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  return [useSyncExternalStore(subscribe, shown, () => "light" as const), setTheme];
}
