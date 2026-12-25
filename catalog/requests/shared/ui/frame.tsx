// The frame every page of Requests sits in: the workspace shell with its places, the search, the
// toasts, and the answers held for the time to undo them.
import {
  Home01Icon,
  InboxCheckIcon,
  LeftToRightListBulletIcon,
  Search01Icon,
  SentIcon,
  Settings01Icon,
  UserCircleIcon,
  WorkflowSquare01Icon,
} from "@forgeron/icons";
import { Link, navigate, useLauncher, useLocation } from "@stackforge/sdk/pages";
import {
  AccountMenu,
  AppSwitcher,
  WorkspaceShell,
  type WorkspaceLink,
} from "@stackforge/ui/blocks/workspace";
import { IconButton } from "@stackforge/ui/identity";
import { Toaster, useToast } from "@stackforge/ui/overlays";
import "@stackforge/ui/styles.css";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import type { listRequests } from "../../modules/requests/index.ts";
import type { listTypes } from "../../modules/types/index.ts";
import { AppContext, useApp, type App } from "./app.tsx";
import { Finder } from "./finder.tsx";
import { flush, heldStore } from "./held.ts";
import { useKept } from "./kept.ts";
import { onNotice } from "./notices.ts";
import "./patterns.css";
import "./requests.css";

/** The places' links go through the router of the pages. */
const RouterLink: WorkspaceLink = (props) => (
  <Link to={props.href} className={props.className} aria-current={props["aria-current"]}>
    {props.children}
  </Link>
);

export type Place = "decide" | "mine" | "all" | "types" | "settings";

const TYPING =
  "input:not([type=checkbox]), textarea, [contenteditable=true], [role=dialog], [role=menu], [role=listbox]";
/** Whether a key is for a field, a menu or the browser, not for the page. */
export const busy = (e: KeyboardEvent): boolean =>
  e.metaKey ||
  e.ctrlKey ||
  e.altKey ||
  (e.target instanceof Element && e.target.closest(TYPING) !== null);

interface FrameProps {
  /** The place lit in the menu; a request's own page tells it from the person. */
  place: Place | ((me: string) => Place);
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}

export function Frame(props: FrameProps) {
  const { data } = useKept<typeof listTypes>("types.list", { closed: true });
  const app = useMemo<App>(
    () =>
      data
        ? { me: data.me.id, admin: data.me.admin, ready: data.ready, types: data.types }
        : { me: "", admin: false, ready: true, types: [] },
    [data],
  );
  return (
    <AppContext.Provider value={app}>
      <Toaster>
        <Shell {...props} />
      </Toaster>
    </AppContext.Provider>
  );
}

/** What is said, and what is held, whatever the page. */
function useMessages(): void {
  const toast = useToast();
  useEffect(
    () => onNotice((n) => void toast.add({ title: n.title, type: n.bad ? "danger" : "success" })),
    [toast.add],
  );
  useEffect(() => {
    const leave = () => flush(true);
    const hide = () => {
      if (document.visibilityState === "hidden") leave();
    };
    addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hide);
    return () => {
      removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hide);
      flush();
    };
  }, []);
}

function Shell({ place, title, actions, children }: FrameProps) {
  const { admin, me } = useApp();
  const here = typeof place === "function" ? place(me) : place;
  const { pathname } = useLocation();
  const launcher = useLauncher();
  const [finding, setFinding] = useState(false);
  const held = useSyncExternalStore(heldStore.subscribe, heldStore.hidden);
  const counts = useKept<typeof listRequests>(
    "requests.list",
    { scope: "mine", limit: 1 },
    { live: "requests" },
  ).data;
  useMessages();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setFinding((on) => !on);
      } else if (e.key === "c" && !busy(e)) {
        e.preventDefault();
        navigate("/new");
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const item = (to: string, label: string, icon: typeof SentIcon, of: Place, count = 0) => ({
    label,
    href: to,
    icon,
    current: here === of,
    ...(count > 0 ? { count } : {}),
  });
  const person = launcher?.person;
  return (
    <>
      <WorkspaceShell
        label="Requests"
        link={RouterLink}
        bodyClassName="rq-body"
        switcher={
          <AppSwitcher
            organization={launcher?.organization.name ?? "Requests"}
            apps={launcher?.apps ?? []}
            current={launcher?.current ?? "requests"}
            hub={launcher?.hub}
          />
        }
        tools={<IconButton icon={Search01Icon} label="Search" onClick={() => setFinding(true)} />}
        nav={[
          {
            items: [
              item(
                "/",
                "To decide",
                InboxCheckIcon,
                "decide",
                Math.max(0, (counts?.toDecide ?? 0) - held.size),
              ),
              item("/mine", "My requests", SentIcon, "mine", counts?.sentBack),
            ],
          },
          ...(admin
            ? [
                {
                  title: "Manage",
                  items: [
                    item("/all", "All requests", LeftToRightListBulletIcon, "all"),
                    item("/types", "Request types", WorkflowSquare01Icon, "types"),
                    item("/settings", "Settings", Settings01Icon, "settings"),
                  ],
                },
              ]
            : []),
        ]}
        account={
          launcher && person ? (
            <AccountMenu
              wide
              person={{
                name: person.name ?? person.email ?? "You",
                email: person.email,
                detail: person.teams.map((t) => t.name).join(", ") || null,
              }}
              links={[
                ...(launcher.account
                  ? [{ label: "Your account", href: launcher.account, icon: UserCircleIcon }]
                  : []),
                ...(launcher.hub ? [{ label: "Hub", href: launcher.hub, icon: Home01Icon }] : []),
              ]}
              signOut={{ label: "Sign out of every app", href: launcher.signOut }}
            />
          ) : null
        }
        title={title}
        actions={actions}
      >
        {children}
      </WorkspaceShell>
      {finding ? <Finder key={pathname} close={() => setFinding(false)} /> : null}
    </>
  );
}

/** Where a page is, under another one. */
export function Crumbs({
  to,
  parent,
  children,
}: {
  to: string;
  parent: string;
  children: ReactNode;
}) {
  return (
    <>
      <Link to={to}>{parent}</Link>
      <b>{children}</b>
    </>
  );
}
