// The frame every page of Administration sits in: the workspace shell of the kit with the places
// on its left, one bar with the page's title, its views and its actions, and the short messages
// that say what was done. `Administration` reads the Organization once for the page inside it.
import {
  ArrowUpRight01Icon,
  CheckmarkBadge01Icon,
  HistoryIcon,
  Home01Icon,
  Package01Icon,
  ShieldKeyIcon,
  Store01Icon,
  Ticket01Icon,
  UserCircleIcon,
  UserGroupIcon,
  UsersIcon,
  type IconDefinition,
} from "@forgeron/icons";
import {
  AccountMenu,
  AppSwitcher,
  WorkspaceShell,
  type WorkspaceLink,
  type WorkspaceNavSection,
} from "@stackforge/ui/blocks/workspace";
import { Button } from "@stackforge/ui/button";
import { AppSearch } from "@stackforge/ui/search";
import { Icon } from "@stackforge/ui/icon";
import { Toaster, useToast } from "@stackforge/ui/overlays";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import { Pills, type PillOption } from "@stackforge/ui/trame-marks";
import {
  Link,
  navigate,
  searchApps,
  useLauncher,
  useLocation,
  type Launcher,
} from "@stackforge/sdk/pages";
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";

import { ADMIN_TEAM, asks, consoleUrl, useMarketOnly, useOrg, type Org } from "./org.ts";
import { Empty } from "./patterns.tsx";
import "./admin.css";

/* ---------------------------------------------------------------- what the page is about */

interface Here {
  /** Null while it comes. */
  org: Org | null;
  /** Whether the person administers the Organization; anyone else only has the Marketplace. */
  admin: boolean;
  /** The person's id; null where the app runs without members (development). */
  me: string | null;
  launcher: Launcher | null | undefined;
}
const HereContext = createContext<Here>({ org: null, admin: true, me: null, launcher: undefined });

/** The Organization and the person, in a page drawn by {@link Administration}. */
export function useHere(): Here & { org: Org } {
  const here = useContext(HereContext);
  if (here.org === null) throw new Error("useHere goes inside Administration.");
  return { ...here, org: here.org };
}

interface AdministrationProps {
  /** The page's title while its data comes. */
  title: string;
  /** Whether members who are not admins open the page too. */
  everyone?: boolean;
  children: ReactNode;
}

/** Reads the Organization, then draws the page; says why when it can't. */
export function Administration(props: AdministrationProps) {
  const launcher = useLauncher();
  const admin = !launcher || launcher.person.teams.some((t) => t.id === ADMIN_TEAM);
  const base = { admin, me: launcher?.person.id ?? null, launcher };
  return (
    <Toaster>
      <Carried />
      {launcher === undefined ? (
        <Ready {...props} here={{ ...base, org: null }} error={undefined} />
      ) : admin ? (
        <AsAdmin {...props} base={base} />
      ) : (
        <AsMember {...props} base={base} />
      )}
    </Toaster>
  );
}
type Read = AdministrationProps & { base: Omit<Here, "org"> };
function AsAdmin({ base, ...props }: Read) {
  const { org, error } = useOrg();
  return <Ready {...props} here={{ ...base, org }} error={error} />;
}
function AsMember({ base, ...props }: Read) {
  const { org, error } = useMarketOnly();
  const { pathname } = useLocation();
  // A member who follows the app's address lands on the one page that is theirs.
  const home = !props.everyone && pathname === "/";
  useEffect(() => {
    if (home) navigate("/marketplace", { replace: true });
  }, [home]);
  if (props.everyone) return <Ready {...props} here={{ ...base, org }} error={error} />;
  return (
    <HereContext.Provider value={{ ...base, org: null }}>
      <Page title={props.title} layout="list">
        {home ? null : (
          <Empty
            scene="lost"
            title="This page is for admins"
            text="Ask one of them if something should change."
            action={<Button onClick={() => navigate("/marketplace")}>See the Marketplace</Button>}
          />
        )}
      </Page>
    </HereContext.Provider>
  );
}
function Ready(props: AdministrationProps & { here: Here; error: Error | undefined }) {
  return (
    <HereContext.Provider value={props.here}>
      {props.here.org ? (
        props.children
      ) : (
        <Page title={props.title} layout="list">
          {props.error ? (
            <Empty
              scene="lost"
              title="This page could not load"
              text={props.error.message}
              action={<Button onClick={() => window.location.reload()}>Try again</Button>}
            />
          ) : (
            <div className="ad-wait">
              <PixelLoader label="Loading" />
            </div>
          )}
        </Page>
      )}
    </HereContext.Provider>
  );
}

/* ---------------------------------------------------------------- saying what was done */

type Message = Parameters<ReturnType<typeof useToast>["add"]>[0];
/** The last message: a page that opens right after shows it again, the one before took it away. */
let carried: { message: Message; at: number } | null = null;
const CARRY_MS = 2000;

function Carried() {
  const { add } = useToast();
  const show = useRef(add);
  useEffect(() => {
    if (carried && Date.now() - carried.at < CARRY_MS) show.current(carried.message);
  }, []);
  return null;
}

/** An action's error, as one line. */
export const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));

export type Change = (
  work: () => Promise<unknown>,
  said: string,
  undo?: () => Promise<unknown>,
) => Promise<boolean>;

/**
 * Makes a change and says it in a short message, with Undo when it has a way back; when it is
 * refused the message says why. Answers whether it was done.
 */
export function useChange(): Change {
  const toast = useToast();
  const say = (message: Message) => {
    carried = { message, at: Date.now() };
    toast.add(message);
  };
  const attempt = async (work: () => Promise<unknown>): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch (error) {
      say({ title: failure(error), type: "danger" });
      return false;
    }
  };
  return async (work, said, undo) => {
    if (!(await attempt(work))) return false;
    say({
      title: said,
      type: "success",
      ...(undo
        ? {
            actionProps: {
              children: "Undo",
              onClick: () => {
                void attempt(undo).then((done) => {
                  if (done) say({ title: "Undone" });
                });
              },
            },
          }
        : {}),
    });
    return true;
  };
}

/* ---------------------------------------------------------------- the frame */

const PLACES: ReadonlyArray<{
  title?: string;
  items: ReadonlyArray<{ to: string; label: string; icon: IconDefinition }>;
}> = [
  { items: [{ to: "/", label: "Overview", icon: Home01Icon }] },
  {
    title: "People",
    items: [
      { to: "/members", label: "Members", icon: UsersIcon },
      { to: "/teams", label: "Teams", icon: UserGroupIcon },
      { to: "/roles", label: "Roles", icon: ShieldKeyIcon },
      { to: "/requests", label: "Requests", icon: Ticket01Icon },
    ],
  },
  {
    title: "Apps",
    items: [
      { to: "/apps", label: "Apps", icon: Package01Icon },
      { to: "/marketplace", label: "Marketplace", icon: Store01Icon },
      { to: "/trust", label: "Trust", icon: CheckmarkBadge01Icon },
    ],
  },
  { title: "Security", items: [{ to: "/audit", label: "Audit log", icon: HistoryIcon }] },
];
const MEMBER_PLACES: typeof PLACES = [
  { items: [{ to: "/marketplace", label: "Marketplace", icon: Store01Icon }] },
];

/** The places' links go through the router of the pages. */
const RouterLink: WorkspaceLink = (props) => (
  <Link to={props.href} className={props.className} aria-current={props["aria-current"]}>
    {props.children}
  </Link>
);

export interface PageProps<V extends string> {
  title: string;
  /** The list this page belongs to. */
  up?: { label: string; to: string };
  views?: {
    options: ReadonlyArray<PillOption<V>>;
    value: V;
    onChange: (value: V) => void;
  };
  tools?: ReactNode;
  /** The one primary action. */
  action?: ReactNode;
  /** The record that is open beside the list. */
  panel?: ReactNode;
  /** `read` is one column of 720px, `list` fills the page, `inbox` draws its own list and reader. */
  layout?: "read" | "list" | "inbox";
  children: ReactNode;
}

export function Page<V extends string>({
  title,
  up,
  views,
  tools,
  action,
  panel,
  layout = "read",
  children,
}: PageProps<V>) {
  const { org, admin, launcher } = useContext(HereContext);
  const { pathname } = useLocation();
  const counts: Record<string, number> =
    org && admin
      ? {
          "/requests": asks(org.market).length,
          "/apps": org.apps.filter((a) => a.waiting).length,
        }
      : {};
  const nav: WorkspaceNavSection[] = (admin ? PLACES : MEMBER_PLACES).map((group) => ({
    ...(group.title ? { title: group.title } : {}),
    items: group.items.map((place) => ({
      label: place.label,
      href: place.to,
      icon: place.icon,
      current:
        place.to === "/"
          ? pathname === "/"
          : pathname === place.to || pathname.startsWith(`${place.to}/`),
      ...(counts[place.to] ? { count: counts[place.to]!, strong: true } : {}),
    })),
  }));
  const cloud = admin ? consoleUrl(launcher?.hub) : null;
  return (
    <WorkspaceShell
      label="Administration"
      link={RouterLink}
      switcher={
        <AppSwitcher
          organization={launcher?.organization.name ?? "Administration"}
          apps={launcher?.apps ?? []}
          current={launcher?.current ?? "admin"}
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
            commands={nav.flatMap((group) =>
              group.items.map((place) => ({
                id: `go:${place.href}`,
                label: `Go to ${place.label}`,
                ...(place.icon ? { icon: place.icon } : {}),
                run: () => navigate(place.href),
              })),
            )}
          />
        ) : null
      }
      nav={nav}
      account={
        launcher ? (
          <>
            {cloud ? (
              <a
                className="fg-nav-i ad-out"
                href={cloud}
                title="Billing, usage, hosting and backups"
              >
                <Icon icon={ArrowUpRight01Icon} size={12} variant="mono" />
                <span className="fg-ws-nav-t">Forgeron Cloud console</span>
              </a>
            ) : null}
            <AccountMenu
              wide
              person={{
                name: launcher.person.name ?? launcher.person.email ?? "You",
                email: launcher.person.email,
                detail: admin ? "Admin" : "Member",
              }}
              links={[
                ...(launcher.account
                  ? [{ label: "Your account", href: launcher.account, icon: UserCircleIcon }]
                  : []),
                ...(launcher.hub ? [{ label: "Hub", href: launcher.hub, icon: Home01Icon }] : []),
              ]}
              signOut={{ label: "Sign out of every app", href: launcher.signOut }}
            />
          </>
        ) : null
      }
      title={
        <>
          {up ? <Link to={up.to}>{up.label}</Link> : null}
          <b role="heading" aria-level={1}>
            {title}
          </b>
          {views ? (
            <Pills
              label="View"
              options={views.options}
              value={views.value}
              onChange={views.onChange}
            />
          ) : null}
        </>
      }
      actions={
        <>
          {tools}
          {action}
        </>
      }
      bodyClassName="ap-fill"
    >
      {layout === "inbox" ? (
        children
      ) : (
        <div className="ap-scroll ap-main">
          {layout === "read" ? <div className="ap-col">{children}</div> : children}
        </div>
      )}
      {panel}
    </WorkspaceShell>
  );
}
