// The frames of the hub, from the workspace shell of @forgeron/ui. The home page sits under the
// top bar (the Organization's switcher, the person); the account page is an app of its own in the
// switcher, with the same sidebar as every other app.
import { Home01Icon, UserCircleIcon } from "@forgeron/icons";
import {
  AccountMenu,
  AppSwitcher,
  WorkspaceShell,
  WorkspaceTopBar,
  type WorkspaceApp,
  type WorkspaceLink,
} from "@stackforge/ui/blocks/workspace";
import { AppSearch } from "@stackforge/ui/search";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import "@stackforge/ui/styles.css";
import { Link, searchApps, type Launcher } from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

import { Grain } from "./grain.tsx";
import "./hub.css";

/** The account page is listed as an app of the switcher, after the apps of the person. */
const ACCOUNT_ID = "account";

function appsOf(launcher: Launcher): WorkspaceApp[] {
  return launcher.account
    ? [...launcher.apps, { id: ACCOUNT_ID, name: "Your account", url: launcher.account }]
    : launcher.apps;
}

function Switcher(props: { launcher: Launcher; current?: string }) {
  return (
    <AppSwitcher
      organization={props.launcher.organization.name}
      apps={appsOf(props.launcher)}
      {...(props.current ? { current: props.current } : {})}
      hub={props.launcher.hub}
      system={[ACCOUNT_ID]}
    />
  );
}

function Account(props: { launcher: Launcher; wide?: boolean }) {
  const { launcher } = props;
  return (
    <AccountMenu
      {...(props.wide ? { wide: true } : { size: 22 })}
      person={{
        name: launcher.person.name ?? launcher.person.email ?? "You",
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
  );
}

/** The home page's frame: the top bar, then a sheet with a centred column. */
export function HubFrame(props: { launcher: Launcher; children: ReactNode }) {
  return (
    <>
      <WorkspaceTopBar
        switcher={<Switcher launcher={props.launcher} />}
        end={
          <>
            <AppSearch apps={props.launcher.apps} search={searchApps} />
            <Account launcher={props.launcher} />
          </>
        }
      />
      <div className="hub-sheet">
        <Grain className="hub-corners" />
        <main className="fg-ws-hub">{props.children}</main>
      </div>
    </>
  );
}

const RouterLink: WorkspaceLink = (props) => (
  <Link to={props.href} className={props.className} aria-current={props["aria-current"]}>
    {props.children}
  </Link>
);

/** The account page's frame: the switcher on Your account, its places, the panel. */
export function AccountFrame(props: { launcher: Launcher; title: ReactNode; children: ReactNode }) {
  return (
    <WorkspaceShell
      label="Your account"
      link={RouterLink}
      switcher={<Switcher launcher={props.launcher} current={ACCOUNT_ID} />}
      tools={<AppSearch apps={props.launcher.apps} search={searchApps} />}
      nav={[
        {
          title: "Your account",
          items: [
            {
              label: "Profile and sessions",
              href: "/account",
              icon: UserCircleIcon,
              current: true,
            },
          ],
        },
        { items: [{ label: "Your apps", href: "/", icon: Home01Icon }] },
      ]}
      account={<Account launcher={props.launcher} wide />}
      title={props.title}
    >
      <div className="fg-ws-body">{props.children}</div>
    </WorkspaceShell>
  );
}

/** What a page shows while its data comes, or when it could not come. */
export function Loading(props: { error?: Error | null | undefined }) {
  if (props.error) return <p className="fg-ws-error">{props.error.message}</p>;
  return (
    <div className="fg-ws-wait">
      <PixelLoader label="Loading" />
    </div>
  );
}
