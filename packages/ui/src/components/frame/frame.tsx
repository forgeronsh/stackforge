// The frame of every app of an Organization: the switcher between the person's apps on top of the
// menu with the search of all of them, their account and the bell at its foot, the app's own places between them, its page in the
// panel. An app gives its places, its title and its body; what is common comes from here, with
// what the front door knows of the person (`@stackforge/sdk/pages`), so every app has the same.
import { BubbleChatIcon, UserCircleIcon } from "@forgeron/icons";
import {
  Link,
  navigate,
  searchApps,
  shortTime,
  useLauncher,
  useNotifications,
  useTheme,
  withBase,
  type Launcher,
  type NotificationGroup,
  type NotificationsState,
} from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

import {
  AccountMenu,
  AppSwitcher,
  WorkspaceFoot,
  WorkspaceShell,
  type WorkspaceApp,
  type WorkspaceLink,
  type WorkspaceNavSection,
  type WorkspaceShellProps,
} from "../forgeron/blocks/workspace.tsx";
import {
  NotificationBell,
  type WorkspaceNotification,
} from "../forgeron/blocks/workspace-notifications.tsx";
import { AppSearch, type SearchCommand } from "../search/search.tsx";

/** A page of the hub (`account`, `notifications`); null on a server without one. */
export const hubPage = (launcher: Launcher, path: string): string | null =>
  launcher.hub === null ? null : `${launcher.hub.replace(/\/$/, "")}/${path}`;

const icon = (path: string | null | undefined) => (path ? withBase(path) : null);

/** The person's apps, with their marks as this app's address serves them. */
export const appsOf = (launcher: Launcher): WorkspaceApp[] =>
  launcher.apps.map((app) => ({ ...app, icon: icon(app.icon) }));

/** A notification as the kit draws it; what leads to the same page is one row. */
export function noteOf(group: NotificationGroup, now: number): WorkspaceNotification {
  const { latest, ids } = group;
  return {
    id: String(latest.id),
    app: { name: latest.appName, icon: icon(latest.icon) },
    title: latest.title,
    body: latest.body,
    href: latest.url,
    when: shortTime(latest.created, now),
    read: latest.read,
    count: ids.length,
  };
}

/** The switcher; `place` names a page that belongs to none of the apps. */
export function Switcher(props: {
  launcher: Launcher;
  place?: Pick<WorkspaceApp, "name" | "icon">;
}) {
  const { launcher, place } = props;
  return (
    <AppSwitcher
      organization={launcher.organization.name}
      apps={appsOf(launcher)}
      current={launcher.current}
      hub={launcher.hub}
      {...(place ? { place } : {})}
    />
  );
}

/** The person: their account, Claude, the theme, sign out. `wide` in an app's menu. */
export function Account(props: { launcher: Launcher; wide?: boolean }) {
  const { launcher } = props;
  const [theme, setTheme] = useTheme();
  const claude = launcher.mcp ? hubPage(launcher, "account/claude") : null;
  return (
    <AccountMenu
      {...(props.wide ? { wide: true } : {})}
      person={{
        name: launcher.person.name ?? launcher.person.email ?? "You",
        email: launcher.person.email,
      }}
      links={[
        ...(launcher.account
          ? [{ label: "Your account", href: launcher.account, icon: UserCircleIcon }]
          : []),
        ...(claude ? [{ label: "Use with Claude", href: claude, icon: BubbleChatIcon }] : []),
      ]}
      theme={theme}
      onThemeChange={setTheme}
      signOut={{ label: "Sign out of every app", href: withBase(launcher.signOut) }}
    />
  );
}

/** The bell; a page that shows the notifications too hands its own reading of them. */
export function Bell(props: { launcher: Launcher; up?: boolean; state: NotificationsState }) {
  const { groups, unread, error, read } = props.state;
  const now = Date.now() / 1000;
  return (
    <NotificationBell
      {...(props.up ? { up: true } : {})}
      notifications={groups?.map((group) => noteOf(group, now))}
      unread={unread}
      onOpen={(note) => {
        const group = groups?.find((g) => String(g.latest.id) === note.id);
        if (group && !group.latest.read) read(group.ids);
      }}
      onReadAll={() => read("all")}
      allHref={hubPage(props.launcher, "notifications")}
      {...(error && groups === undefined ? { error: error.message } : {})}
    />
  );
}

/** The way to each place of an app's menu, as commands of the search window. */
const placesOf = (nav: readonly WorkspaceNavSection[]): SearchCommand[] =>
  nav.flatMap((section) =>
    (section.items ?? []).map((place) => ({
      id: `go:${place.href}`,
      label: `Go to ${place.label}`,
      ...(place.icon ? { icon: place.icon } : {}),
      run: () => navigate(place.href),
    })),
  );

/**
 * The glass, and the window that looks in all the person's apps. An app hands its `nav`, so that
 * the window goes to its places, and its own `commands`, which come before them.
 */
export function Search(props: {
  launcher: Launcher;
  nav?: readonly WorkspaceNavSection[];
  commands?: readonly SearchCommand[];
}) {
  const { launcher, nav = [], commands = [] } = props;
  return (
    <AppSearch
      apps={appsOf(launcher)}
      {...(launcher.current ? { current: launcher.current } : {})}
      search={searchApps}
      navigate={navigate}
      commands={[...commands, ...placesOf(nav)]}
    />
  );
}

function Foot(props: { launcher: Launcher }) {
  const state = useNotifications();
  return (
    <WorkspaceFoot>
      <Account launcher={props.launcher} wide />
      <Bell launcher={props.launcher} state={state} up />
    </WorkspaceFoot>
  );
}

/** The places' links go through the router of the pages. */
const RouterLink: WorkspaceLink = (props) => (
  <Link to={props.href} className={props.className} aria-current={props["aria-current"]}>
    {props.children}
  </Link>
);

export interface AppFrameProps extends Omit<WorkspaceShellProps, "switcher" | "account" | "link"> {
  /** The app's name: the menu's, and the switcher's in development, where there is no person. */
  label: string;
  /** The page belongs to none of the apps of the switcher: its name and mark. */
  place?: Pick<WorkspaceApp, "name" | "icon">;
  /** What the app can do from the search window, before the way to its places. */
  commands?: readonly SearchCommand[];
}

/** The whole frame of an app's page. The shared bar of `mountPages` steps aside for it. */
export function AppFrame({ place, commands = [], ...shell }: AppFrameProps): ReactNode {
  const launcher = useLauncher();
  return (
    <WorkspaceShell
      {...shell}
      link={RouterLink}
      switcher={
        launcher ? (
          <Switcher launcher={launcher} {...(place ? { place } : {})} />
        ) : (
          <AppSwitcher organization={shell.label} apps={[]} />
        )
      }
      tools={
        <>
          {shell.tools}
          {launcher ? <Search launcher={launcher} nav={shell.nav} commands={commands} /> : null}
        </>
      }
      account={launcher ? <Foot launcher={launcher} /> : null}
    />
  );
}
