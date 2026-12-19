/// <reference lib="dom" />
/*
 * The shared bar of every app (P2-15): a thin bar on top with the launcher on the left (a grid
 * of the apps the person may open, and the way back to the hub) and the person on the right
 * (their account, sign out). {@link mountPages} draws it in `#sf-shell`, so every app gets the
 * same one without writing it.
 *
 * Its data comes from the runtime's front door, on the app's own address with the app's own
 * cookie (`GET /_sf/launcher`): the list follows the person's access, and opening another app
 * is a plain link, the runtime's handshake signing the person in there without a form. Where
 * the front has no members (`stackforge dev`), the request fails and no bar is drawn.
 *
 * An app that draws its own frame with the switcher and the person's menu in it reads the data
 * with {@link useLauncher}, and the bar steps aside.
 *
 * Its look follows the Trame variables of @forgeron/ui when the app loads them, with the same
 * values as fallbacks, so it needs no stylesheet of its own.
 */

import {
  createElement,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { withBase } from "./base.ts";

/** One app of the launcher. */
export interface LauncherApp {
  /** Its address label: `notes` for `notes.<domain>`. */
  id: string;
  name: string;
  summary: string | null;
  url: string;
  /** Its mark, served by the address the page is on (`/_sf/icons/<id>`); none: its letter. */
  icon?: string | null;
}

/** What the front door tells the bar. */
export interface Launcher {
  organization: { name: string };
  person: {
    id: string;
    name: string | null;
    email: string | null;
    teams: { id: string; name: string }[];
  };
  /** The label of the app the page belongs to. */
  current: string;
  /** The hub's address, when the server runs one. */
  hub: string | null;
  /** The account page, on the hub. */
  account: string | null;
  /** The path that signs out of every app. */
  signOut: string;
  /** The Organization's one MCP address, and the name of its connector in an assistant. */
  mcp?: { url: string; name: string } | null;
  apps: LauncherApp[];
}

/** Where the bar reads its data. */
const LAUNCHER_PATH = "/_sf/launcher";

/** Reads the bar's data; `null` where the app runs without members (development) or signed out. */
export async function loadLauncher(fetcher: typeof fetch = fetch): Promise<Launcher | null> {
  try {
    const response = await fetcher(withBase(LAUNCHER_PATH), {
      headers: { accept: "application/json" },
      credentials: "same-origin",
    });
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<Launcher>;
    return Array.isArray(body.apps) && typeof body.current === "string" ? (body as Launcher) : null;
  } catch {
    return null;
  }
}

/** One read of the bar's data per page load, shared by the bar and the app's own frame. */
let once: Promise<Launcher | null> | null = null;
function launcherOnce(): Promise<Launcher | null> {
  once ??= loadLauncher();
  return once;
}

/*
 * An app that draws the launcher in its own frame (the workspace shell of @forgeron/ui) says so by
 * reading the data with {@link useLauncher}: while one of its components does, the bar steps aside.
 */
let framing = 0;
const framingListeners = new Set<() => void>();
function setFraming(delta: number): void {
  framing += delta;
  for (const listener of framingListeners) listener();
}
function subscribeFraming(listener: () => void): () => void {
  framingListeners.add(listener);
  return () => framingListeners.delete(listener);
}

/**
 * The launcher's data for an app that draws its own frame: `undefined` while it comes, `null`
 * without members (development) or signed out. The shared bar is not drawn while a component
 * reads it, so the app's switcher and account menu are the only ones.
 */
export function useLauncher(): Launcher | null | undefined {
  const [launcher, setLauncher] = useState<Launcher | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setFraming(1);
    void launcherOnce().then((data) => {
      if (live) setLauncher(data);
    });
    return () => {
      live = false;
      setFraming(-1);
    };
  }, []);
  return launcher;
}

/** Up to two letters for a name: "Ada Lovelace" → "AL", "notes" → "N". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words.slice(0, 1);
  return letters.map((w) => (w ?? "").charAt(0).toUpperCase()).join("") || "?";
}

/** A hue that stays the same for an app wherever it shows. */
export function hueOf(id: string): number {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) % 360;
  return hash;
}

/** The height of the bar: pages may size themselves with `var(--sf-shell-height)`. */
const SHELL_HEIGHT = 40;

const CSS = `
:root{--sf-shell-height:${SHELL_HEIGHT}px}
.sf-shell{position:sticky;top:0;z-index:50;display:flex;align-items:center;gap:8px;height:${SHELL_HEIGHT}px;padding:0 8px;box-sizing:border-box;background:var(--bg,#f3f3f1);color:var(--ink,#151515);font:13px/1.4 var(--ui,ui-sans-serif,system-ui,sans-serif)}
.sf-shell *{box-sizing:border-box}
.sf-shell button,.sf-shell a{font:inherit;color:inherit}
.sf-shell-key{display:inline-flex;align-items:center;gap:8px;height:28px;padding:0 8px;border:1px solid transparent;border-radius:var(--r2,5px);background:none;cursor:pointer;text-decoration:none;white-space:nowrap}
.sf-shell-key:hover,.sf-shell-key[aria-expanded=true]{background:var(--surface,#fff);border-color:var(--line-2,#cbcbc5);box-shadow:0 1px 0 var(--edge,#bdbdb6)}
.sf-shell-key:focus-visible,.sf-shell-tile:focus-visible,.sf-shell-item:focus-visible,.sf-shell-home:focus-visible{outline:2px solid var(--info,#1f58d0);outline-offset:1px}
.sf-shell-org{font-weight:600}
.sf-shell-sep{color:var(--ink-3,#75756e)}
.sf-shell-app{color:var(--ink-2,#55554e)}
.sf-shell-grid-icon{display:grid;grid-template-columns:repeat(3,3px);gap:2px}
.sf-shell-grid-icon i{width:3px;height:3px;border-radius:1px;background:currentColor}
.sf-shell-end{margin-left:auto;position:relative}
.sf-shell-avatar{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--fill-2,#e6e6e2);font-size:11px;font-weight:600}
.sf-shell-pop{position:absolute;top:36px;min-width:240px;padding:8px;border-radius:var(--r3,8px);background:var(--surface,#fff);box-shadow:var(--pop,0 0 0 1px rgba(0,0,0,.07),0 10px 28px -8px rgba(0,0,0,.22));z-index:60}
.sf-shell-launcher{left:8px;width:340px}
.sf-shell-menu{right:0}
.sf-shell-title{margin:2px 4px 8px;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--ink-3,#75756e)}
.sf-shell-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
.sf-shell-tile{display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 4px;border:1px solid transparent;border-radius:var(--r2,5px);text-align:center;text-decoration:none}
.sf-shell-tile:hover{background:var(--fill-1,#f0f0ed)}
.sf-shell-tile[aria-current=page]{border-color:var(--line-2,#cbcbc5);background:var(--fill-1,#f0f0ed)}
.sf-shell-mark{display:inline-grid;place-items:center;width:36px;height:36px;border-radius:var(--r3,8px);color:#fff;font-weight:600;font-size:15px;box-shadow:inset 0 -2px 0 rgba(0,0,0,.18)}
.sf-shell-icon{display:block}
.sf-shell-name{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sf-shell-empty{margin:8px 4px 12px;color:var(--ink-2,#55554e)}
.sf-shell-home{display:flex;justify-content:center;align-items:center;width:100%;height:32px;margin-top:8px;border:1px solid var(--line-2,#cbcbc5);border-radius:var(--r2,5px);background:var(--surface,#fff);box-shadow:0 1px 0 var(--edge,#bdbdb6);text-decoration:none;font-weight:500}
.sf-shell-home:hover{background:var(--fill-1,#f0f0ed)}
.sf-shell-who{padding:4px 8px 8px;border-bottom:1px solid var(--line,#e2e2dd);margin-bottom:4px}
.sf-shell-who b{display:block}
.sf-shell-who span{color:var(--ink-3,#75756e)}
.sf-shell-item{display:flex;align-items:center;height:30px;padding:0 8px;border-radius:var(--r2,5px);text-decoration:none}
.sf-shell-item:hover{background:var(--fill-1,#f0f0ed)}
`;

function useStyle(): void {
  useEffect(() => {
    if (document.getElementById("sf-shell-style")) return;
    const style = document.createElement("style");
    style.id = "sf-shell-style";
    style.textContent = CSS;
    document.head.appendChild(style);
  }, []);
}

/** Closes a popover on Escape or a click outside `ref`. */
function useDismiss(open: boolean, close: () => void, ref: { current: HTMLElement | null }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onClick = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open, close, ref]);
}

function GridIcon(): ReactNode {
  return createElement(
    "span",
    { className: "sf-shell-grid-icon", "aria-hidden": true },
    ...Array.from({ length: 9 }, (_, i) => createElement("i", { key: i })),
  );
}

/** The mark of an app: its icon, or its first letter on its own colour. */
export function AppMark(props: { app: Pick<LauncherApp, "id" | "name" | "icon">; size?: number }) {
  const size = props.size ?? 36;
  if (props.app.icon) {
    return createElement("img", {
      className: "sf-shell-icon",
      src: withBase(props.app.icon),
      alt: "",
      width: size,
      height: size,
      style: { flex: "none", borderRadius: Math.round(size / 4.5) },
    });
  }
  return createElement(
    "span",
    {
      className: "sf-shell-mark",
      "aria-hidden": true,
      style: {
        flex: "none",
        background: `hsl(${hueOf(props.app.id)} 42% 42%)`,
        width: size,
        height: size,
        fontSize: Math.round(size * 0.42),
      },
    },
    initials(props.app.name).charAt(0),
  );
}

/** The grid of apps, and the way back to the hub. */
export function LauncherPanel(props: { launcher: Launcher }): ReactNode {
  const { launcher } = props;
  const onHub = launcher.current === "hub";
  return createElement(
    "div",
    null,
    createElement("p", { className: "sf-shell-title" }, `Apps of ${launcher.organization.name}`),
    launcher.apps.length === 0
      ? createElement("p", { className: "sf-shell-empty" }, "No app is open to you yet.")
      : createElement(
          "nav",
          { className: "sf-shell-grid", "aria-label": "Apps" },
          ...launcher.apps.map((app) =>
            createElement(
              "a",
              {
                key: app.id,
                href: app.url,
                className: "sf-shell-tile",
                title: app.summary ?? app.name,
                "aria-current": app.id === launcher.current ? "page" : undefined,
              },
              createElement(AppMark, { app }),
              createElement("span", { className: "sf-shell-name" }, app.name),
            ),
          ),
        ),
    launcher.hub && !onHub
      ? createElement("a", { href: launcher.hub, className: "sf-shell-home" }, "Back to the hub")
      : null,
  );
}

/** The bar as drawn from its data. */
export function ShellBar(props: { launcher: Launcher }): ReactNode {
  useStyle();
  const { launcher } = props;
  const [open, setOpen] = useState<"apps" | "me" | null>(null);
  const appsRef = useRef<HTMLDivElement>(null);
  const meRef = useRef<HTMLDivElement>(null);
  const close = () => setOpen(null);
  useDismiss(open === "apps", close, appsRef);
  useDismiss(open === "me", close, meRef);
  const here = launcher.apps.find((a) => a.id === launcher.current);
  const person = launcher.person.name ?? launcher.person.email ?? "You";
  return createElement(
    "header",
    { className: "sf-shell", "data-stackforge-shell-bar": "" },
    createElement(
      "div",
      { ref: appsRef },
      createElement(
        "button",
        {
          type: "button",
          className: "sf-shell-key",
          "aria-haspopup": "true",
          "aria-expanded": open === "apps",
          onClick: () => setOpen(open === "apps" ? null : "apps"),
        },
        createElement(GridIcon),
        createElement("span", { className: "sf-shell-org" }, launcher.organization.name),
        here
          ? createElement(
              "span",
              { className: "sf-shell-app" },
              createElement("span", { className: "sf-shell-sep" }, "/ "),
              here.name,
            )
          : null,
      ),
      open === "apps"
        ? createElement(
            "div",
            { className: "sf-shell-pop sf-shell-launcher", role: "dialog", "aria-label": "Apps" },
            createElement(LauncherPanel, { launcher }),
          )
        : null,
    ),
    createElement(
      "div",
      { className: "sf-shell-end", ref: meRef },
      createElement(
        "button",
        {
          type: "button",
          className: "sf-shell-key",
          "aria-haspopup": "menu",
          "aria-expanded": open === "me",
          "aria-label": `${person}: account`,
          onClick: () => setOpen(open === "me" ? null : "me"),
        },
        createElement("span", { className: "sf-shell-avatar" }, initials(person)),
      ),
      open === "me"
        ? createElement(
            "div",
            { className: "sf-shell-pop sf-shell-menu", role: "menu" },
            createElement(
              "div",
              { className: "sf-shell-who" },
              createElement("b", null, person),
              launcher.person.email ? createElement("span", null, launcher.person.email) : null,
            ),
            launcher.account
              ? createElement(
                  "a",
                  { href: launcher.account, className: "sf-shell-item", role: "menuitem" },
                  "Your account",
                )
              : null,
            createElement(
              "a",
              { href: withBase(launcher.signOut), className: "sf-shell-item", role: "menuitem" },
              "Sign out of every app",
            ),
          )
        : null,
    ),
  );
}

/** The bar: reads its data once, and draws nothing where there is none. */
export function Shell(): ReactNode {
  const [launcher, setLauncher] = useState<Launcher | null>(null);
  const framed = useSyncExternalStore(
    subscribeFraming,
    () => framing > 0,
    () => false,
  );
  useEffect(() => {
    let live = true;
    void launcherOnce().then((data) => {
      if (live) setLauncher(data);
    });
    return () => {
      live = false;
    };
  }, []);
  return launcher && !framed ? createElement(ShellBar, { launcher }) : null;
}
