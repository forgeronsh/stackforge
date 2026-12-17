// The frame every page of Tasks sits in: the places on the left, a header with the page's name
// and its tools, the page below. Pages pass their header and body; the shell knows no data but
// the unread count of the inbox, which a page may hand it.
import {
  BoxIcon,
  InboxIcon,
  LayerIcon,
  RepeatIcon,
  Sun01Icon,
  Target02Icon,
  UserCircleIcon,
  ZapIcon,
} from "@forgeron/icons";
import { Icon, Logo } from "@forgeron/ui";
import "@forgeron/ui/styles.css";
import { Link, useLocation } from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

import "./tasks.css";

const PLACES = [
  { to: "/", label: "Today", icon: Sun01Icon },
  { to: "/inbox", label: "Inbox", icon: InboxIcon },
  { to: "/issues?mine=1", label: "My issues", icon: UserCircleIcon },
  { to: "/issues", label: "All issues", icon: ZapIcon },
  { to: "/triage", label: "Triage", icon: Target02Icon },
  { to: "/cycles", label: "Cycles", icon: RepeatIcon },
  { to: "/projects", label: "Projects", icon: BoxIcon },
  { to: "/views", label: "Views", icon: LayerIcon },
] as const;

function current(to: string, pathname: string, search: URLSearchParams): boolean {
  const [path, query] = to.split("?");
  if (path === "/") return pathname === "/";
  if (!pathname.startsWith(path ?? "")) return false;
  const mine = search.get("mine") === "1";
  return path === "/issues" ? (query === "mine=1") === mine && pathname === "/issues" : true;
}

export function Shell(props: { title: ReactNode; tools?: ReactNode; children: ReactNode }) {
  const { pathname, search } = useLocation();
  return (
    <div className="tk-app">
      <nav className="tk-side" aria-label="Places">
        <div className="tk-brand">
          <Logo size={18} />
          Tasks
        </div>
        {PLACES.map((place) => (
          <Link
            key={place.to}
            to={place.to}
            className={current(place.to, pathname, search) ? "tk-nav is-current" : "tk-nav"}
          >
            <Icon icon={place.icon} size={14} />
            {place.label}
          </Link>
        ))}
      </nav>
      <main className="tk-main">
        <header className="tk-head">
          <h1>{props.title}</h1>
          {props.tools ? <div className="tk-tools">{props.tools}</div> : null}
        </header>
        <div className="tk-body">{props.children}</div>
      </main>
    </div>
  );
}

/** What a page shows while its data comes, or when it could not come. */
export function Loading(props: { error?: Error | undefined; loading: boolean }) {
  if (props.error) return <p className="tk-error">{props.error.message}</p>;
  return props.loading ? <p className="tk-pad">Loading…</p> : null;
}
