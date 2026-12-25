// The frame every page of Administration sits in: the workspace shell of @forgeron/ui, with the
// Organization's switcher on top of the places, the person at the bottom, and the page in the
// raised panel under its title bar. Pages pass their crumbs, their actions and their body.
import {
  Analytics01Icon,
  CreditCardIcon,
  Database01Icon,
  FingerPrintIcon,
  HistoryIcon,
  Home01Icon,
  Key01Icon,
  Package01Icon,
  PlugSocketIcon,
  Settings01Icon,
  Store01Icon,
  ShieldKeyIcon,
  Ticket01Icon,
  UserCircleIcon,
  UserGroupIcon,
  UsersIcon,
  Activity01Icon,
} from "@forgeron/icons";
import {
  AccountMenu,
  AppMark,
  AppSwitcher,
  WorkspaceShell,
  type WorkspaceLink,
} from "@stackforge/ui/blocks/workspace";
import { AppSearch } from "@stackforge/ui/search";
import { Blueprint, type BlueprintScene } from "@stackforge/ui/blueprint";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import "@stackforge/ui/styles.css";
import { Link, navigate, searchApps, useLauncher, useLocation } from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

import "./admin.css";

// The places of the workspace prototype (round 3): Administration, Organization, Settings.
const PLACES = [
  {
    title: "Administration",
    items: [
      { to: "/", label: "Overview", icon: Home01Icon },
      { to: "/analytics", label: "Analytics", icon: Analytics01Icon },
      { to: "/apps", label: "Apps", icon: Package01Icon },
      { to: "/marketplace", label: "Marketplace", icon: Store01Icon },
      { to: "/consumption", label: "Consumption", icon: Activity01Icon },
    ],
  },
  {
    title: "Organization",
    items: [
      { to: "/members", label: "Members", icon: UsersIcon },
      { to: "/teams", label: "Teams", icon: UserGroupIcon },
      { to: "/requests", label: "Access requests", icon: Ticket01Icon },
      { to: "/roles", label: "Roles and permissions", icon: ShieldKeyIcon },
    ],
  },
  {
    title: "Settings",
    items: [
      { to: "/settings", label: "General", icon: Settings01Icon },
      { to: "/settings/sign-in", label: "Sign-in and security", icon: FingerPrintIcon },
      { to: "/settings/integrations", label: "Integrations", icon: PlugSocketIcon },
      { to: "/settings/keys", label: "API and deploy keys", icon: Key01Icon },
      { to: "/audit", label: "Audit log", icon: HistoryIcon },
      { to: "/settings/billing", label: "Billing", icon: CreditCardIcon },
      { to: "/settings/data", label: "Data and backups", icon: Database01Icon },
    ],
  },
] as const;

const MEMBER_PLACES = [
  {
    title: "Administration",
    items: [{ to: "/marketplace", label: "Marketplace", icon: Store01Icon }],
  },
] as const;

const current = (to: string, pathname: string) =>
  to === "/" || to === "/settings" ? pathname === to : pathname.startsWith(to);

/** The places' links go through the router of the pages. */
const RouterLink: WorkspaceLink = (props) => (
  <Link to={props.href} className={props.className} aria-current={props["aria-current"]}>
    {props.children}
  </Link>
);

/** The crumbs of a page: links to the pages above it, its own name last. */
export function Crumbs(props: { parts: ReadonlyArray<[string, string?]> }) {
  return (
    <>
      {props.parts.map(([label, to], i) =>
        to && i < props.parts.length - 1 ? (
          <span key={label} className="fg-ws-crumbs">
            <Link to={to}>{label}</Link>
            <span className="fg-faint">/</span>
          </span>
        ) : (
          <b key={label}>{label}</b>
        ),
      )}
    </>
  );
}

export function Shell(props: { title: ReactNode; tools?: ReactNode; children: ReactNode }) {
  const { pathname } = useLocation();
  const launcher = useLauncher();
  const person = launcher?.person.name ?? launcher?.person.email ?? "You";
  // Everyone opens the Marketplace, to ask for an app; the rest is for the admin team.
  const admin = !launcher || launcher.person.teams.some((t) => t.id === "admin");
  return (
    <WorkspaceShell
      label="Administration"
      className="adm"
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
          />
        ) : null
      }
      nav={(admin ? PLACES : MEMBER_PLACES).map((section) => ({
        // The first places carry no heading: the app's name is just above them.
        ...(section.title === "Administration" ? {} : { title: section.title }),
        items: section.items.map((place) => ({
          label: place.label,
          href: place.to,
          icon: place.icon,
          current: current(place.to, pathname),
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
      actions={props.tools}
    >
      <div className="fg-ws-body">{props.children}</div>
    </WorkspaceShell>
  );
}

/** A titled part of a page: a pixel heading on a line, what sits on its right, its rows. */
export function Section(props: { title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="adm-sec">
      <div className="adm-sec-h">
        <h3>{props.title}</h3>
        {props.aside}
      </div>
      {props.children}
    </section>
  );
}

/** An app's mark: its Stamp when the person's apps have one, else its first letter. */
export function AppIcon(props: { id: string; name: string; size: number }) {
  const icon = useLauncher()?.apps.find((app) => app.id === props.id)?.icon;
  return <AppMark app={{ name: props.name, icon: icon ?? null }} size={props.size} />;
}

/** The head of a page: its name, one line, its actions. */
export function Head(props: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="fg-ws-head">
      <div className="fg-b-col">
        <h2 className="fg-b-h2">{props.title}</h2>
        {props.sub ? <p className="fg-muted">{props.sub}</p> : null}
      </div>
      {props.children ? <span className="fg-ws-head-end">{props.children}</span> : null}
    </div>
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
export function Empty(props: {
  scene: BlueprintScene;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="fg-slab fg-bempty">
      <Blueprint scene={props.scene} />
      <b>{props.title}</b>
      <p>{props.description}</p>
      {props.action}
    </div>
  );
}

/** A date and time, short, in the reader's language. */
export const when = (at: string) =>
  new Date(at).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** An action's error, as one line for the page. */
export const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));
