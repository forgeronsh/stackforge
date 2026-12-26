// The frame every page of Helpdesk sits in: the frame of every app, with its places in the menu.
import {
  Building01Icon,
  ChartNoAxesColumnIcon,
  InboxIcon,
  ListIcon,
  Settings01Icon,
  UserCircleIcon,
  UserIcon,
} from "@forgeron/icons";
import { AppFrame } from "@stackforge/ui/frame";
import { useShortcuts } from "@stackforge/ui/hooks/use-shortcuts";
import { Toaster } from "@stackforge/ui/overlays";
import "@stackforge/ui/styles.css";
import { useLocation } from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

import type { countTickets } from "../../modules/tickets/index.ts";
import { DeskProvider, useDesk } from "./desk.tsx";
import { NewTicket } from "./new-ticket.tsx";
import { PeopleContext, type People } from "./people.tsx";
import { useRead } from "./read.ts";
import { Shortcuts } from "./shortcuts.tsx";
import "./helpdesk.css";

interface FrameProps {
  title: ReactNode;
  actions?: ReactNode;
  people: People;
  /** The page draws its own columns: nothing of the frame scrolls. */
  bodyClassName?: string | undefined;
  className?: string | undefined;
  children: ReactNode;
}

export function Frame(props: FrameProps) {
  const desk = useDesk();
  const { pathname } = useLocation();
  const { data: counts } = useRead<typeof countTickets>("tickets.counts", {}, { live: "tickets" });
  const here = pathname.split("/")[1] || "my";
  const place = (to: string, label: string, icon: typeof InboxIcon, count = 0) => ({
    href: `/${to}`,
    label,
    icon,
    current: here === to,
    ...(count > 0 ? { count } : {}),
  });
  useShortcuts({ c: () => desk.show("new"), "?": () => desk.show("keys") });

  return (
    <PeopleContext value={props.people}>
      <AppFrame
        label="Helpdesk"
        className={props.className ? `hd ${props.className}` : "hd"}
        nav={[
          {
            items: [
              place("my", "My tickets", UserCircleIcon, counts?.mine),
              place("unassigned", "Unassigned", UserIcon, counts?.unassigned),
              place("all", "All tickets", ListIcon),
            ],
          },
          ...(desk.inboxes.length
            ? [
                {
                  title: "Inboxes",
                  items: desk.inboxes.map((x) => place(x.place, x.name, InboxIcon)),
                },
              ]
            : []),
          {
            title: "Workspace",
            items: [
              place("customers", "Customers", Building01Icon),
              place("reports", "Reports", ChartNoAxesColumnIcon),
              place("settings", "Settings", Settings01Icon),
            ],
          },
        ]}
        title={props.title}
        actions={props.actions}
        {...(props.bodyClassName ? { bodyClassName: props.bodyClassName } : {})}
      >
        {props.children}
      </AppFrame>
      {desk.dialog === "new" ? <NewTicket onClose={() => desk.show(null)} /> : null}
      {desk.dialog === "keys" ? <Shortcuts onClose={() => desk.show(null)} /> : null}
    </PeopleContext>
  );
}

/** What a page needs around it: the toasts and the desk. */
export const inDesk = (Page: () => ReactNode) =>
  function DeskPage() {
    return (
      <Toaster>
        <DeskProvider>
          <Page />
        </DeskProvider>
      </Toaster>
    );
  };
