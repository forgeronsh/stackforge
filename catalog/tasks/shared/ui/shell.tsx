// The frame every page of Tasks sits in: the places of the person, then their teams with what
// belongs to each, and around the page what all of them share: the names of things, the people,
// what can be done to an issue.
import {
  BoxIcon,
  CheckListIcon,
  InboxIcon,
  PlusIcon,
  UserGroupIcon,
  ViewIcon,
} from "@forgeron/icons";
import type { WorkspaceNavItem } from "@stackforge/ui/blocks/workspace";
import { AppFrame } from "@stackforge/ui/frame";
import { Toaster } from "@stackforge/ui/overlays";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import "@stackforge/ui/styles.css";
import { useLauncher, useLocation } from "@stackforge/sdk/pages";
import { useContext, useEffect, type ComponentType, type ReactNode } from "react";

import type { listInbox } from "../../modules/inbox/queries/list-inbox.query.ts";
import type { listIssues } from "../../modules/issues/queries/list-issues.query.ts";
import type { listProjects } from "../../modules/planning/index.ts";
import type { lookup } from "../../modules/teams/index.ts";
import { CatalogContext, EMPTY_CATALOG, type Catalog, type TeamInfo } from "./catalog.ts";
import { BarButton } from "./patterns.tsx";
import { PeopleContext } from "./people.tsx";
import { useRead } from "./read.ts";
import { ToolsProvider } from "./tools.tsx";
import { useTools, type Draft } from "./use-tools.ts";
import { usePeople } from "./use-people.ts";
import "./tasks.css";

function Providers(props: { children: ReactNode }) {
  const found = useRead<typeof lookup>("teams.lookup", {});
  const projects = useRead<typeof listProjects>("planning.projects", {});
  const catalog: Catalog = found.data
    ? { ready: true, ...found.data, projects: projects.data ?? [] }
    : EMPTY_CATALOG;
  return (
    <Toaster>
      <CatalogContext value={catalog}>
        <PeopleContext value={usePeople()}>
          <ToolsProvider>{props.children}</ToolsProvider>
        </PeopleContext>
      </CatalogContext>
    </Toaster>
  );
}

/** A page of the app: its component finds the teams, the people and the tools around it. */
export const inTasks = (Page: ComponentType) => () => (
  <Providers>
    <Page />
  </Providers>
);

/** The team the address is about: `/teams/OPS/triage`, or the one of `/issues/OPS-12`. */
function teamOf(pathname: string, teams: readonly TeamInfo[]): TeamInfo | undefined {
  const [, place, name = ""] = pathname.split("/");
  const key = place === "teams" ? name : place === "issues" ? name.replace(/-\d+$/, "") : "";
  return teams.find((t) => t.key === decodeURIComponent(key).toUpperCase());
}

/** The bar and the menu of a page. */
export function Frame(props: {
  title: ReactNode;
  actions?: ReactNode;
  /** The people the page's issues name, so that their names show. */
  people?: readonly (string | null | undefined)[];
  /** What a new issue takes from the page. */
  start?: Partial<Draft>;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const me = useLauncher()?.person.id ?? "";
  const catalog = useContext(CatalogContext);
  const people = usePeople(props.people);
  const { from, create } = useTools();
  const start = props.start ?? {};
  useEffect(() => from(start), [JSON.stringify(start)]);

  const open = teamOf(pathname, catalog.teams);
  const inbox = useRead<typeof listInbox>("inbox.list", { limit: 1 }, { live: "issues" });
  const triage = useRead<typeof listIssues>(
    "issues.list",
    { teamId: open?.id ?? "none", families: ["triage"], limit: 500 },
    { live: "issues" },
  );

  const place = (
    href: string,
    label: string,
    more: Partial<WorkspaceNavItem> = {},
  ): WorkspaceNavItem => ({
    label,
    href,
    current: pathname === href || (href !== "/" && pathname.startsWith(`${href}/`)),
    ...more,
  });
  const team = (t: TeamInfo): WorkspaceNavItem => {
    const at = `/teams/${t.key}`;
    const inside = [
      ...(t.settings.triage.enabled || triage.data?.length
        ? [place(`${at}/triage`, "Triage", { count: triage.data?.length ?? 0 })]
        : []),
      ...(t.settings.cycles.enabled ? [place(`${at}/cycle`, "Cycle")] : []),
    ];
    return place(at, t.name, {
      icon: UserGroupIcon,
      current: t === open && !inside.some((i) => i.current),
      ...(t === open ? { items: inside } : {}),
    });
  };
  const mine = catalog.teams.filter((t) => t.memberIds.includes(me));
  const others = catalog.teams.filter((t) => !t.memberIds.includes(me));
  const unread = inbox.data?.unread ?? 0;

  return (
    <PeopleContext value={people}>
      <AppFrame
        label="Tasks"
        nav={[
          {
            items: [
              place("/", "My work", { icon: CheckListIcon }),
              place("/inbox", "Inbox", { icon: InboxIcon, count: unread }),
              place("/projects", "Projects", { icon: BoxIcon }),
              place("/views", "Views", { icon: ViewIcon }),
            ],
          },
          ...(mine.length > 0 ? [{ title: "Your teams", items: mine.map(team) }] : []),
          ...(others.length > 0
            ? [{ title: mine.length > 0 ? "Other teams" : "Teams", items: others.map(team) }]
            : []),
        ]}
        commands={[
          {
            id: "new-issue",
            label: "New issue",
            icon: PlusIcon,
            shortcut: ["C"],
            run: () => create(),
          },
        ]}
        title={props.title}
        actions={props.actions}
        bodyClassName="fg-ap-fill"
      >
        {props.children}
      </AppFrame>
    </PeopleContext>
  );
}

/** The one main button of a page of issues. */
export function AddIssue() {
  const { create } = useTools();
  return <BarButton primary icon={PlusIcon} label="New issue" onClick={() => create()} />;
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
