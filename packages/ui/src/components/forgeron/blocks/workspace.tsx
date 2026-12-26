import {
  ArrowDown01Icon,
  Home01Icon,
  Logout01Icon,
  Menu01Icon,
  type IconDefinition,
} from "@forgeron/icons";
import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Avatar } from "../avatar";
import { Button } from "../button";
import { Segmented } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icon";
import { IconButton } from "../identity";
import { Count } from "../trame-marks";
import { WorkspacePanel } from "./workspace-panel";

/** One app of the organization, as the switcher lists it. */
export interface WorkspaceApp {
  id: string;
  name: string;
  summary?: string | null;
  url: string;
  /** An image for its mark; none: its first letter. */
  icon?: string | null;
  /** How many things of the app wait for the person: a number on its mark. */
  waiting?: number;
}

/** Another organization the person belongs to. */
export interface WorkspaceOrganization {
  name: string;
  url: string;
}

/** The person signed in. */
export interface WorkspacePerson {
  name: string;
  email?: string | null;
}

/** A link of the account menu. */
export interface WorkspaceMenuLink {
  label: string;
  href: string;
  icon?: IconDefinition;
}

/** One place of an app's navigation. */
export interface WorkspaceNavItem {
  label: string;
  href: string;
  icon?: IconDefinition;
  /** A count on the right; `strong` draws it in ink (something waits). */
  count?: number;
  strong?: boolean;
  current?: boolean;
  items?: ReadonlyArray<WorkspaceNavItem>;
}

export interface WorkspaceNavSection {
  title?: string;
  items?: ReadonlyArray<WorkspaceNavItem>;
  /** The app's own rows, after the items: a tree of pages. */
  content?: ReactNode;
}

/** What draws an internal link: an anchor by default, a router's link in an app. */
export type WorkspaceLink = ComponentType<{
  href: string;
  className?: string;
  "aria-current"?: "page";
  children?: ReactNode;
}>;

const Anchor: WorkspaceLink = ({ href, className, children, ...rest }) => (
  <a href={href} className={className} aria-current={rest["aria-current"]}>
    {children}
  </a>
);

/** The first letter of a name: "Notes" → "N". */
function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "?";
}

/** The mark of an app: its image alone, or a key with its first letter. `system` draws it in ink. */
export function AppMark(props: {
  app: Pick<WorkspaceApp, "name" | "icon">;
  size?: number;
  system?: boolean;
  className?: string;
}) {
  const size = props.size ?? 32;
  const style: CSSProperties = {
    width: size,
    height: size,
    fontSize: Math.max(10, Math.round(size * 0.44)),
  };
  return (
    <span
      className={cx("fg-ws-mark", props.system && "fg-ws-mark-sys", props.className)}
      style={style}
      aria-hidden="true"
    >
      {props.app.icon ? (
        <img src={props.app.icon} alt="" width={size} height={size} />
      ) : (
        initial(props.app.name)
      )}
    </span>
  );
}

/** How many things wait, on a mark or a tile. Nothing for none. */
export function WaitingCount({ value }: { value: number | undefined }) {
  if (!value) return null;
  return (
    <span className="fg-ws-num">
      {value > 99 ? "99+" : value}
      <span className="fg-ws-sr"> waiting for you</span>
    </span>
  );
}

export interface AppSwitcherProps {
  organization: string;
  apps: ReadonlyArray<WorkspaceApp>;
  /** The id of the app the page belongs to; none: the button shows the organization. */
  current?: string;
  /** A place that is not one of the apps (the person's account): its name and its mark. */
  place?: Pick<WorkspaceApp, "name" | "icon">;
  /** The hub's address: a "Back to the Hub" key under the apps, except on the hub. */
  hub?: string | null;
  /** The person's other organizations, under the apps. */
  organizations?: ReadonlyArray<WorkspaceOrganization>;
  /** Ids of the apps drawn as system apps when they have no image. */
  system?: ReadonlyArray<string>;
  /** Drawn when no app is open to the person. */
  empty?: ReactNode;
}

/** The switcher: the current app (or the organization) and, open, every app of the person. */
export function AppSwitcher(props: AppSwitcherProps) {
  const here = props.place ?? props.apps.find((app) => app.id === props.current);
  const isSystem = (id: string) => props.system?.includes(id) ?? false;
  const away = props.place !== undefined || (props.current ?? "hub") !== "hub";
  const others = props.organizations ?? [];
  return (
    <div className="fg-ws-launch">
      <WorkspacePanel
        label="Apps"
        width={320}
        trigger={
          <button type="button" className="fg-ws-switch">
            {here ? (
              <AppMark
                app={here}
                size={here.icon ? 20 : 18}
                system={!props.place && isSystem(props.current ?? "")}
              />
            ) : (
              <Avatar name={props.organization} size={20} variant="ink" />
            )}
            <b>{here ? here.name : props.organization}</b>
            <Icon icon={ArrowDown01Icon} size={12} variant="mono" className="fg-faint" />
          </button>
        }
      >
        {props.apps.length === 0 ? (
          <p className="fg-ws-none">{props.empty ?? "No app is open to you yet."}</p>
        ) : (
          <nav className="fg-ws-grid" aria-label="Apps">
            {props.apps.map((app) => {
              const current = !props.place && app.id === props.current;
              return (
                <a
                  key={app.id}
                  href={app.url}
                  title={app.summary ?? app.name}
                  className="fg-ws-tile"
                  aria-current={current ? "page" : undefined}
                >
                  <span className="fg-ws-tile-mark">
                    <AppMark app={app} size={36} system={isSystem(app.id)} />
                    <WaitingCount value={app.waiting} />
                  </span>
                  <span className="fg-ws-tile-n">{app.name}</span>
                </a>
              );
            })}
          </nav>
        )}
        {props.hub && away ? (
          <Button href={props.hub} className="fg-ws-wide">
            <Icon icon={Home01Icon} size={12} variant="mono" />
            Back to the Hub
          </Button>
        ) : null}
        {others.length > 0 ? (
          <>
            <div className="fg-ws-panel-l">
              {others.length === 1 ? "Your other Organization" : "Your other Organizations"}
            </div>
            {others.map((organization) => (
              <a key={organization.url} href={organization.url} className="fg-ws-item">
                <Avatar name={organization.name} size={20} variant="ink" />
                {organization.name}
              </a>
            ))}
          </>
        ) : null}
      </WorkspacePanel>
    </div>
  );
}

export type WorkspaceTheme = "light" | "dark";

export interface AccountMenuProps {
  person: WorkspacePerson;
  links?: ReadonlyArray<WorkspaceMenuLink>;
  signOut?: WorkspaceMenuLink;
  /** The theme shown and what changes it; without `onThemeChange`, no choice of theme. */
  theme?: WorkspaceTheme;
  onThemeChange?: (theme: WorkspaceTheme) => void;
  /** The sidebar's form: the name beside the avatar, the panel above. */
  wide?: boolean;
  size?: number;
}

/** The person's menu: who is signed in, their account, the theme, sign out. */
export function AccountMenu(props: AccountMenuProps) {
  const { person, onThemeChange } = props;
  const item = (link: WorkspaceMenuLink, icon: IconDefinition | undefined) => (
    <a key={link.href + link.label} href={link.href} className="fg-ws-item">
      {icon ? <Icon icon={icon} size={12} variant="mono" /> : null}
      {link.label}
    </a>
  );
  return (
    <WorkspacePanel
      label="Your account"
      width={248}
      side={props.wide ? "top" : "bottom"}
      align={props.wide ? "start" : "end"}
      trigger={
        <button
          type="button"
          className={cx("fg-ws-acct", props.wide && "fg-ws-acct-wide")}
          aria-label={`${person.name}, your account`}
        >
          <Avatar name={person.name} size={props.size ?? 20} />
          {props.wide ? <span className="fg-ws-acct-n">{person.name}</span> : null}
        </button>
      }
    >
      <div className="fg-ws-acct-h">
        <Avatar name={person.name} size={32} />
        <span>
          <b>{person.name}</b>
          {person.email && person.email !== person.name ? <span>{person.email}</span> : null}
        </span>
      </div>
      {props.links?.map((link) => item(link, link.icon))}
      {onThemeChange ? (
        <div className="fg-ws-item fg-ws-item-set">
          Theme
          <Segmented
            size="sm"
            label="Theme"
            value={props.theme ?? "light"}
            onChange={(value) => onThemeChange(value === "dark" ? "dark" : "light")}
            options={[
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </div>
      ) : null}
      {props.signOut ? item(props.signOut, props.signOut.icon ?? Logout01Icon) : null}
    </WorkspacePanel>
  );
}

/** The foot of an app's menu: the person (an {@link AccountMenu} with `wide`), then the bell. */
export function WorkspaceFoot(props: { children: ReactNode }) {
  return <div className="fg-ws-foot">{props.children}</div>;
}

export interface WorkspaceShellProps {
  /** The switcher on top of the sidebar (an {@link AppSwitcher}). */
  switcher: ReactNode;
  /** Keys beside the switcher (search, new). */
  tools?: ReactNode;
  nav: ReadonlyArray<WorkspaceNavSection>;
  /** The bottom of the sidebar (a {@link WorkspaceFoot}). */
  account?: ReactNode;
  /** The title bar: the page's name or its crumbs, and its actions on the right. */
  title: ReactNode;
  actions?: ReactNode;
  /** Draws the places' links; an anchor by default. */
  link?: WorkspaceLink;
  /** The body's class: `fg-ws-scroll` (default) scrolls, a page with its own layout passes another. */
  bodyClassName?: string;
  /** The navigation's name for assistive technology. */
  label?: string;
  /** A menu of 250px instead of 232, when its rows are long. */
  wide?: boolean;
  /** `fg-ws-framed` draws it as a framed window of fixed height (a preview) instead of the page. */
  className?: string;
  children: ReactNode;
}

/** The whole frame of an app's page, filling the window. */
export function WorkspaceShell(props: WorkspaceShellProps) {
  const Link = props.link ?? Anchor;
  // On a phone (760px and less) the sidebar is a drawer, opened by the menu key of the title bar:
  // a modal panel over the page, closed by Escape, the backdrop or following one of its links.
  const [open, setOpen] = useState(false);
  const side = useRef<HTMLElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const frame = root.current;
    side.current?.querySelector<HTMLElement>("a, button")?.focus();
    const key = (event: KeyboardEvent) => {
      // A panel opened from the sidebar takes its own Escape first.
      if (event.key === "Escape" && !document.querySelector(".fg-ws-panel")) setOpen(false);
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      frame?.querySelector<HTMLElement>(".fg-ws-menu")?.focus();
    };
  }, [open]);
  const item = (entry: WorkspaceNavItem) => (
    <div key={entry.href + entry.label}>
      <Link
        href={entry.href}
        className={cx("fg-nav-i", entry.current && "fg-on")}
        aria-current={entry.current ? "page" : undefined}
      >
        {entry.icon ? <Icon icon={entry.icon} size={12} variant="mono" /> : null}
        <span className="fg-ws-nav-t">{entry.label}</span>
        {entry.count ? <Count value={entry.count} tone={entry.strong ? "ink" : "default"} /> : null}
      </Link>
      {entry.items?.length ? <div className="fg-nav-sub">{entry.items.map(item)}</div> : null}
    </div>
  );
  const label = props.label ?? "Places";
  return (
    <div
      ref={root}
      className={cx("fg-app fg-ws-app", props.wide && "fg-ws-wide", props.className)}
      data-drawer={open ? "open" : undefined}
    >
      <aside
        ref={side}
        id="fg-ws-side"
        className="fg-side"
        aria-label={label}
        {...(open ? { role: "dialog", "aria-modal": true } : {})}
      >
        <div className="fg-ws fg-ws-row">
          {props.switcher}
          {props.tools ? <span className="fg-ws-tools">{props.tools}</span> : null}
        </div>
        <nav
          className="fg-ws-side-scroll"
          aria-label={label}
          onClick={(event) => {
            if ((event.target as Element).closest("a")) setOpen(false);
          }}
        >
          {props.nav.map((section, i) => (
            <div key={section.title ?? i}>
              {section.title ? <div className="fg-nav-l">{section.title}</div> : null}
              {section.items?.map(item)}
              {section.content}
            </div>
          ))}
        </nav>
        {props.account ? <div className="fg-ws-side-foot">{props.account}</div> : null}
      </aside>
      {open ? (
        <button
          type="button"
          className="fg-ws-scrim"
          aria-label="Close the menu"
          tabIndex={-1}
          onClick={() => setOpen(false)}
        />
      ) : null}
      <section className="fg-main" inert={open || undefined}>
        <div className="fg-tb">
          <IconButton
            icon={Menu01Icon}
            label="Open the menu"
            className="fg-ws-menu"
            aria-expanded={open}
            aria-controls="fg-ws-side"
            onClick={() => setOpen(true)}
          />
          <span className="fg-ws-crumbs">{props.title}</span>
          {props.actions ? <span className="fg-tb-end">{props.actions}</span> : null}
        </div>
        <div className={props.bodyClassName ?? "fg-ws-scroll"}>{props.children}</div>
      </section>
    </div>
  );
}

/** The top bar of a page without a sidebar (the hub): the switcher, a middle, the person. */
export function WorkspaceTopBar(props: {
  switcher: ReactNode;
  children?: ReactNode;
  end?: ReactNode;
}) {
  return (
    <header className="fg-ws-top">
      {props.switcher}
      {props.children ? <div className="fg-ws-top-mid">{props.children}</div> : null}
      <span className="fg-ws-top-end">{props.end}</span>
    </header>
  );
}
