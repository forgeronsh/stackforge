// The frame every page of Administration sits in: the places on the left, a header with the
// page's name and its tools, the page below. Pages pass their header and body.
import { DashboardSquare01Icon, HistoryIcon, UserGroupIcon, UserIcon } from "@forgeron/icons";
import { Blueprint, Icon, Logo, type BlueprintScene } from "@forgeron/ui";
import "@forgeron/ui/styles.css";
import { Link, useLocation } from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

import "./admin.css";

const PLACES = [
  { to: "/", label: "Members", icon: UserIcon },
  { to: "/teams", label: "Teams", icon: UserGroupIcon },
  { to: "/apps", label: "Apps", icon: DashboardSquare01Icon },
  { to: "/audit", label: "Audit log", icon: HistoryIcon },
] as const;

const current = (to: string, pathname: string) =>
  to === "/" ? pathname === "/" : pathname.startsWith(to);

export function Shell(props: { title: ReactNode; tools?: ReactNode; children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <div className="ad-app">
      <nav className="ad-side" aria-label="Places">
        <div className="ad-brand">
          <Logo size={18} />
          Administration
        </div>
        {PLACES.map((place) => (
          <Link
            key={place.to}
            to={place.to}
            className={current(place.to, pathname) ? "ad-nav is-current" : "ad-nav"}
          >
            <Icon icon={place.icon} size={14} />
            {place.label}
          </Link>
        ))}
      </nav>
      <main className="ad-main">
        <header className="ad-head">
          <h1>{props.title}</h1>
          {props.tools ? <div className="ad-tools">{props.tools}</div> : null}
        </header>
        <div className="ad-body">{props.children}</div>
      </main>
    </div>
  );
}

/** What a page shows while its data comes, or when it could not come. */
export function Loading(props: { error?: Error | undefined; loading: boolean }) {
  if (props.error) return <p className="ad-error">{props.error.message}</p>;
  return props.loading ? <p className="ad-pad">Loading…</p> : null;
}

/** Every empty state shows a Blueprint scene, its title and one line. */
export function Empty(props: {
  scene: BlueprintScene;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="ad-empty">
      <Blueprint scene={props.scene} />
      <strong>{props.title}</strong>
      <span className="ad-cell-dim">{props.description}</span>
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
