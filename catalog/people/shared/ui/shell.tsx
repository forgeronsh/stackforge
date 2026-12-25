// The frame of a page: the shared workspace shell, the places, the bar with one main button.
import {
  Analytics01Icon,
  Calendar03Icon,
  Doc01Icon,
  Exchange01Icon,
  Home01Icon,
  Money01Icon,
  Settings01Icon,
  UserAdd01Icon,
  UserCircleIcon,
  UserIcon,
  UserMultipleIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { Link, useLauncher, useLocation } from "@stackforge/sdk/pages";
import {
  AccountMenu,
  AppSwitcher,
  WorkspaceShell,
  type WorkspaceLink,
} from "@stackforge/ui/blocks/workspace";
import "@stackforge/ui/styles.css";
import type { ReactNode } from "react";

import "./people.css";
import { useApp } from "./store.tsx";
import { cls } from "./words.ts";

const RouterLink: WorkspaceLink = (props) => (
  <Link to={props.href} className={props.className} aria-current={props["aria-current"]}>
    {props.children}
  </Link>
);

export function Page(props: {
  title: ReactNode;
  views?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const app = useApp();
  const launcher = useLauncher();
  const { pathname } = useLocation();
  const place = (label: string, href: string, icon: IconDefinition, count = 0) => ({
    label,
    href,
    icon,
    ...(count > 0 ? { count } : {}),
    current: href === "/" ? pathname === "/" : pathname.startsWith(href),
  });
  const toRead = app.documents?.documents.filter((d) => d.must && !d.read).length ?? 0;
  const arrivals = place("Arrivals", "/arrivals", UserAdd01Icon, app.hr ? app.journeys.length : 0);
  const nav = [
    {
      items: [
        place("Home", "/", Home01Icon),
        place("Directory", "/people", UserMultipleIcon),
        place("Time off", "/time-off", Calendar03Icon, app.waiting.length),
        place("Documents", "/documents", Doc01Icon, app.me === null ? 0 : toRead),
        ...(!app.hr && !app.manager && app.journeys.length > 0 ? [arrivals] : []),
      ],
    },
    ...(app.hr
      ? [
          {
            title: "HR",
            items: [
              arrivals,
              place("Changes", "/changes", Exchange01Icon, app.changes.length),
              place("Payroll", "/payroll", Money01Icon),
              place("Reports", "/reports", Analytics01Icon),
              place("Settings", "/settings", Settings01Icon),
            ],
          },
        ]
      : app.manager
        ? [{ title: "My team", items: [arrivals] }]
        : []),
  ];
  return (
    <WorkspaceShell
      label="People"
      link={RouterLink}
      switcher={
        <AppSwitcher
          organization={launcher?.organization.name ?? "People"}
          apps={launcher?.apps ?? []}
          current={launcher?.current ?? "people"}
          hub={launcher?.hub}
        />
      }
      nav={nav}
      account={
        launcher ? (
          <AccountMenu
            wide
            person={{
              name: launcher.person.name ?? launcher.person.email ?? "You",
              email: launcher.person.email,
            }}
            links={[
              ...(app.me
                ? [{ label: "My profile", href: `/people/${app.me.id}`, icon: UserIcon }]
                : []),
              ...(launcher.account
                ? [{ label: "Your account", href: launcher.account, icon: UserCircleIcon }]
                : []),
              ...(launcher.hub ? [{ label: "Hub", href: launcher.hub, icon: Home01Icon }] : []),
            ]}
            signOut={{ label: "Sign out of every app", href: launcher.signOut }}
          />
        ) : null
      }
      title={
        <>
          {typeof props.title === "string" ? <b>{props.title}</b> : props.title}
          {props.views}
        </>
      }
      actions={props.actions}
      bodyClassName={cls("fg-ap-fill", props.className)}
    >
      {props.children}
    </WorkspaceShell>
  );
}
