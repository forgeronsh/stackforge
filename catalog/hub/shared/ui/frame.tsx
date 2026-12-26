// The frames of the hub. Its own pages (home, all apps, notifications) sit on a sheet under the
// top bar: the switcher, the search, the bell, the person. The account has the frame of every app, with its
// places in the menu.
import {
  ArrowLeft01Icon,
  BubbleChatIcon,
  Key01Icon,
  LaptopIcon,
  UserCircleIcon,
} from "@forgeron/icons";
import {
  navigate,
  useLauncher,
  useLocation,
  type Launcher,
  type NotificationsState,
} from "@stackforge/sdk/pages";
import { WorkspaceTopBar } from "@stackforge/ui/blocks/workspace";
import { Blueprint } from "@stackforge/ui/blueprint";
import { Account, AppFrame, Bell, Search, Switcher } from "@stackforge/ui/frame";
import { Grain } from "@stackforge/ui/grain";
import { IconButton } from "@stackforge/ui/identity";
import { Toaster } from "@stackforge/ui/overlays";
import "@stackforge/ui/styles.css";
import type { MouseEvent, ReactNode } from "react";

import { pageOfHub } from "./places.ts";
import "./hub.css";

/** Opens the hub's own pages without a reload, wherever the link is drawn, the panels included. */
function follow(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  const to = link && !link.target ? pageOfHub(link.href, window.location.origin) : null;
  if (to === null) return;
  event.preventDefault();
  navigate(to);
}

/** A page of the hub. Without a launcher yet, the bar keeps its height and stays empty. */
export function HubFrame(props: {
  launcher: Launcher | undefined;
  notifications: NotificationsState;
  /** The grain in the corners of the sheet: on the home page. */
  grain?: boolean;
  children: ReactNode;
}) {
  const { launcher } = props;
  return (
    <Toaster>
      <div className="hub" onClick={follow}>
        {launcher ? (
          <WorkspaceTopBar
            switcher={<Switcher launcher={launcher} />}
            end={
              <>
                <Search launcher={launcher} />
                <Bell launcher={launcher} state={props.notifications} />
                <Account launcher={launcher} />
              </>
            }
          />
        ) : (
          <div className="hub-bar" />
        )}
        <div className="hub-sheet">
          {props.grain ? <Grain /> : null}
          <main className="hub-main">{props.children}</main>
        </div>
      </div>
    </Toaster>
  );
}

/** The name of a page of the hub, the way back, its actions. */
export function Head(props: { title: string; children?: ReactNode }) {
  return (
    <header className="hub-head">
      <IconButton icon={ArrowLeft01Icon} label="Back to the Hub" href="/" />
      <h1>{props.title}</h1>
      {props.children ? <span className="hub-head-end">{props.children}</span> : null}
    </header>
  );
}

/** What stands in for the pages where there are no members: `stackforge dev`. */
export function NoMembers() {
  return (
    <main className="hub-main">
      <div className="fg-ap-empty">
        <Blueprint scene="lost" />
        <b>The hub lists the apps of an Organization</b>
        <p>Members see it once they sign in to a server; there is none in development.</p>
      </div>
    </main>
  );
}

const PLACES = [
  { label: "Profile", href: "/account", icon: UserCircleIcon },
  { label: "Sessions", href: "/account/sessions", icon: LaptopIcon },
  { label: "Claude", href: "/account/claude", icon: BubbleChatIcon },
  { label: "Keys", href: "/account/keys", icon: Key01Icon },
];

/** A page of the person's account. */
export function AccountFrame(props: { title: string; children: ReactNode }) {
  const { pathname } = useLocation();
  const launcher = useLauncher();
  if (launcher === null) return <NoMembers />;
  return (
    <Toaster>
      <div onClick={follow}>
        <AppFrame
          label="Your account"
          place={{ name: "Account", icon: "/account.svg" }}
          nav={[
            {
              items: PLACES.filter((p) => p.href !== "/account/claude" || launcher?.mcp).map(
                (place) => ({ ...place, current: place.href === pathname }),
              ),
            },
          ]}
          title={<b>{props.title}</b>}
        >
          <div className="hub-body">{props.children}</div>
        </AppFrame>
      </div>
    </Toaster>
  );
}

/** One line of the account: what it is, what it means, what can be done. */
export function Row(props: { title: ReactNode; help?: ReactNode; children?: ReactNode }) {
  return (
    <div className="hub-set">
      <span className="hub-set-t">
        <b>{props.title}</b>
        {props.help ? <span>{props.help}</span> : null}
      </span>
      {props.children ? <span className="hub-set-c">{props.children}</span> : null}
    </div>
  );
}
