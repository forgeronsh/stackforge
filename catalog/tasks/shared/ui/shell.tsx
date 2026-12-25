// The frame every page of Tasks sits in: the workspace shell of @forgeron/ui, with the
// Organization's switcher on top of the places, the person at the bottom, the page in the raised
// panel under its title bar. The shell knows no data but the inbox's unread count, which a page
// may hand it.
import {
  BoxIcon,
  Home01Icon,
  InboxIcon,
  LayerIcon,
  PlusIcon,
  RepeatIcon,
  Sun01Icon,
  Target02Icon,
  UserCircleIcon,
  ZapIcon,
} from "@forgeron/icons";
import {
  AccountMenu,
  AppSwitcher,
  WorkspaceShell,
  type WorkspaceLink,
} from "@stackforge/ui/blocks/workspace";
import { Button } from "@stackforge/ui/button";
import { AppSearch } from "@stackforge/ui/search";
import { Blueprint, type BlueprintScene } from "@stackforge/ui/blueprint";
import { Icon } from "@stackforge/ui/icon";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import "@stackforge/ui/styles.css";
import {
  Link,
  navigate,
  searchApps,
  useLauncher,
  useLocation,
  useQuery,
} from "@stackforge/sdk/pages";
import { useEffect, useState, type ReactNode } from "react";

import type { listProjects } from "../../modules/planning/index.ts";
import type { lookup } from "../../modules/teams/index.ts";
import { CatalogContext, EMPTY_CATALOG, type Catalog } from "./catalog.ts";
import { NewIssue } from "./new-issue.tsx";
import { PeopleContext } from "./people.tsx";
import { usePeople } from "./use-people.ts";
import "./tasks.css";

const PLACES = [
  {
    items: [
      { to: "/", label: "Today", icon: Sun01Icon },
      { to: "/inbox", label: "Inbox", icon: InboxIcon },
      { to: "/issues?mine=1", label: "My issues", icon: UserCircleIcon },
    ],
  },
  {
    title: "Workspace",
    items: [
      { to: "/issues", label: "All issues", icon: ZapIcon },
      { to: "/triage", label: "Triage", icon: Target02Icon },
      { to: "/cycles", label: "Cycles", icon: RepeatIcon },
      { to: "/projects", label: "Projects", icon: BoxIcon },
      { to: "/views", label: "Views", icon: LayerIcon },
    ],
  },
] as const;

/** The same places, from the search window. */
const GO_TO = PLACES.flatMap((section) =>
  section.items.map((place) => ({
    id: `go:${place.to}`,
    label: `Go to ${place.label}`,
    icon: place.icon,
    run: () => navigate(place.to),
  })),
);

function current(to: string, pathname: string, search: URLSearchParams): boolean {
  const [path, query] = to.split("?");
  if (path === "/") return pathname === "/";
  if (!pathname.startsWith(path ?? "")) return false;
  const mine = search.get("mine") === "1";
  return path === "/issues" ? (query === "mine=1") === mine && pathname === "/issues" : true;
}

/** The places' links go through the router of the pages. */
const RouterLink: WorkspaceLink = (props) => (
  <Link to={props.href} className={props.className} aria-current={props["aria-current"]}>
    {props.children}
  </Link>
);

/**
 * The frame of a page. `unread` is the inbox's count, when the page knows it. `flush` hands the
 * whole panel to the page (lists and boards draw edge to edge); otherwise the body is a column.
 */
export function Shell(props: {
  title: ReactNode;
  tools?: ReactNode;
  unread?: number;
  flush?: boolean;
  /** The people the page's issues name, so that their names show. */
  people?: readonly (string | null | undefined)[];
  /** The team a new issue is filed in from here. */
  teamId?: string | undefined;
  children: ReactNode;
}) {
  const { pathname, search } = useLocation();
  const launcher = useLauncher();
  const person = launcher?.person.name ?? launcher?.person.email ?? "You";
  const people = usePeople(props.people);
  const found = useQuery<typeof lookup>("teams.lookup", {});
  const projects = useQuery<typeof listProjects>("planning.projects", {});
  const catalog: Catalog = found.data
    ? { ready: true, ...found.data, projects: projects.data ?? [] }
    : EMPTY_CATALOG;
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const at = event.target as HTMLElement;
      const typing = at.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(at.tagName);
      if (typing || event.metaKey || event.ctrlKey || event.altKey || event.key !== "c") return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setCreating(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  return (
    <CatalogContext value={catalog}>
      <PeopleContext value={people}>
        <WorkspaceShell
          label="Tasks"
          link={RouterLink}
          switcher={
            <AppSwitcher
              organization={launcher?.organization.name ?? "Tasks"}
              apps={launcher?.apps ?? []}
              current={launcher?.current ?? "tasks"}
              hub={launcher?.hub}
            />
          }
          tools={
            launcher ? (
              <AppSearch
                apps={launcher.apps}
                current={launcher.current}
                search={searchApps}
                navigate={navigate}
                commands={[
                  {
                    id: "new-issue",
                    label: "New issue",
                    icon: PlusIcon,
                    shortcut: ["C"],
                    run: () => setCreating(true),
                  },
                  ...GO_TO,
                ]}
              />
            ) : null
          }
          nav={PLACES.map((section) => ({
            ...("title" in section ? { title: section.title } : {}),
            items: section.items.map((place) => ({
              label: place.label,
              href: place.to,
              icon: place.icon,
              current: current(place.to, pathname, search),
              ...(place.to === "/inbox" && props.unread
                ? { count: props.unread, strong: true }
                : {}),
            })),
          }))}
          account={
            launcher ? (
              <AccountMenu
                wide
                person={{
                  name: person,
                  email: launcher.person.email,
                  detail: launcher.person.teams.map((t) => t.name).join(", ") || null,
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
          title={props.title}
          actions={
            <>
              {props.tools}
              <Button
                size="sm"
                variant="primary"
                kbd="C"
                className="tk-newbtn"
                onClick={() => setCreating(true)}
              >
                <Icon icon={PlusIcon} size={12} variant="mono" />
                <span>New issue</span>
              </Button>
            </>
          }
        >
          {props.flush ? props.children : <div className="fg-ws-body">{props.children}</div>}
        </WorkspaceShell>
        {creating ? <NewIssue teamId={props.teamId} onClose={() => setCreating(false)} /> : null}
      </PeopleContext>
    </CatalogContext>
  );
}

/** What a page shows while its data comes, or when it could not come. */
export function Loading(props: { error?: Error | undefined; loading: boolean }) {
  if (props.error) return <p className="fg-ws-error">{props.error.message}</p>;
  return props.loading ? (
    <div className="fg-ws-wait">
      <PixelLoader label="Loading" />
    </div>
  ) : null;
}

/** Every empty state shows a Blueprint scene, its title and one line. */
export function Empty(props: { scene: BlueprintScene; title: string; description: string }) {
  return (
    <div className="fg-bempty">
      <Blueprint scene={props.scene} />
      <b>{props.title}</b>
      <p>{props.description}</p>
    </div>
  );
}
