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
import { cx } from "../cx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../dropdown-menu";
import { Icon } from "../icon";
import { IconButton } from "../identity";
import { Count } from "../trame-marks";

/** One app of the organization, as the switcher lists it. */
export interface WorkspaceApp {
  id: string;
  name: string;
  summary?: string | null;
  url: string;
  /** An image for its mark; none: its first letter. */
  icon?: string | null;
}

/** The person signed in. */
export interface WorkspacePerson {
  name: string;
  email?: string | null;
  /** One line under the name in the sidebar (a team, a role). */
  detail?: string | null;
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
  items: ReadonlyArray<WorkspaceNavItem>;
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

/** The mark of an app: a key with its image, or its first letter. `system` draws it in ink. */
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
        <img src={props.app.icon} alt="" width={size - 2} height={size - 2} />
      ) : (
        initial(props.app.name)
      )}
    </span>
  );
}

/** Closes a popover on Escape or a click outside `ref`. */
function useDismiss(open: boolean, close: () => void, ref: { current: HTMLElement | null }) {
  useEffect(() => {
    if (!open) return;
    const off = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) close();
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("mousedown", off);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", off);
      document.removeEventListener("keydown", esc);
    };
  }, [open, close, ref]);
}

export interface AppSwitcherProps {
  organization: string;
  apps: ReadonlyArray<WorkspaceApp>;
  /** The id of the app the page belongs to; none: the button shows the organization. */
  current?: string;
  /** The hub's address: a "Back to the hub" key closes the panel, except on the hub. */
  hub?: string | null;
  /** Ids of the apps drawn as system apps (Administration). */
  system?: ReadonlyArray<string>;
  /** Drawn when no app is open to the person. */
  empty?: ReactNode;
}

/** The switcher: the current app (or the organization) and, open, every app of the person. */
export function AppSwitcher(props: AppSwitcherProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  const here = props.apps.find((app) => app.id === props.current);
  const isSystem = (id: string) => props.system?.includes(id) ?? false;
  return (
    <div className="fg-ws-launch" ref={ref}>
      <button
        type="button"
        className="fg-ws-switch"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {here ? (
          <AppMark app={here} size={here.icon ? 20 : 18} system={isSystem(here.id)} />
        ) : (
          <Avatar name={props.organization} size={18} variant="ink" />
        )}
        <b>{here ? here.name : props.organization}</b>
        <Icon icon={ArrowDown01Icon} size={12} variant="mono" className="fg-faint" />
      </button>
      {open ? (
        <div className="fg-ws-pop" role="dialog" aria-label="Apps">
          <div className="fg-ws-pop-h">{props.organization}</div>
          {props.apps.length === 0 ? (
            <div className="fg-ws-pop-empty">{props.empty ?? "No app is open to you yet."}</div>
          ) : (
            <nav className="fg-ws-grid" aria-label="Apps">
              {props.apps.map((app) => (
                <a
                  key={app.id}
                  href={app.url}
                  title={app.summary ?? app.name}
                  className={cx("fg-ws-tile", app.id === props.current && "fg-on")}
                  aria-current={app.id === props.current ? "page" : undefined}
                >
                  <AppMark app={app} system={isSystem(app.id)} />
                  <span>{app.name}</span>
                </a>
              ))}
            </nav>
          )}
          {props.hub && props.current !== undefined && props.current !== "hub" ? (
            <Button href={props.hub} className="fg-ws-back">
              <Icon icon={Home01Icon} size={12} variant="mono" />
              Back to the hub
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface AccountMenuProps {
  person: WorkspacePerson;
  links?: ReadonlyArray<WorkspaceMenuLink>;
  signOut?: WorkspaceMenuLink;
  /** The sidebar's form: the name and its line beside the avatar. */
  wide?: boolean;
  size?: number;
}

/** The person's menu: who is signed in, their account, sign out. */
export function AccountMenu(props: AccountMenuProps) {
  const { person } = props;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className={cx("fg-ws-acct", props.wide && "fg-ws-acct-wide")}
            aria-label={`${person.name}: account`}
          >
            <Avatar name={person.name} size={props.size ?? 20} />
            {props.wide ? (
              <span className="fg-ws-acct-n">
                {person.name}
                {person.detail ? <span className="fg-faint">{person.detail}</span> : null}
              </span>
            ) : null}
          </button>
        }
      />
      <DropdownMenuContent align={props.wide ? "start" : "end"}>
        <div className="fg-ws-acct-h">
          <b>{person.name}</b>
          {person.email && person.email !== person.name ? (
            <span className="fg-faint">{person.email}</span>
          ) : null}
        </div>
        {props.links?.length ? <DropdownMenuSeparator /> : null}
        {props.links?.map((link) => (
          <DropdownMenuItem key={link.href} render={<a href={link.href} />}>
            {link.icon ? <Icon icon={link.icon} size={12} variant="mono" /> : null}
            {link.label}
          </DropdownMenuItem>
        ))}
        {props.signOut ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem render={<a href={props.signOut.href} />}>
              <Icon icon={props.signOut.icon ?? Logout01Icon} size={12} variant="mono" />
              {props.signOut.label}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface WorkspaceShellProps {
  /** The switcher on top of the sidebar (an {@link AppSwitcher}). */
  switcher: ReactNode;
  /** Keys beside the switcher (search, new). */
  tools?: ReactNode;
  nav: ReadonlyArray<WorkspaceNavSection>;
  /** The bottom of the sidebar (an {@link AccountMenu} with `wide`). */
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
      if (event.key === "Escape") setOpen(false);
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
      className={cx("fg-app fg-ws-app", props.className)}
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
              {section.items.map(item)}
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
