// The frame of a page: the one of every app, with the places of People.
import {
  Analytics01Icon,
  Calendar03Icon,
  Doc01Icon,
  Exchange01Icon,
  Home01Icon,
  Money01Icon,
  Settings01Icon,
  UserAdd01Icon,
  UserMultipleIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { useLocation } from "@stackforge/sdk/pages";
import { AppFrame } from "@stackforge/ui/frame";
import "@stackforge/ui/styles.css";
import type { ReactNode } from "react";

import "./people.css";
import { useApp } from "./store.tsx";
import { cls } from "./words.ts";

export function Page(props: {
  title: ReactNode;
  views?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const app = useApp();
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
    <AppFrame
      label="People"
      nav={nav}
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
    </AppFrame>
  );
}
