// The frame of every page: the frame of the apps, with the places of the CRM and its lists.
import {
  Building02Icon,
  ChartUpIcon,
  KanbanIcon,
  ListIcon,
  PlusIcon,
  Settings01Icon,
  Sun01Icon,
  UsersIcon,
} from "@forgeron/icons";
import { useLocation } from "@stackforge/sdk/pages";
import { AppFrame } from "@stackforge/ui/frame";
import type { MouseEvent, ReactNode } from "react";

import { useCrm } from "./store.tsx";

/** Where the menu says New list; the page behind it stays. */
export const NEW_LIST = "/lists/new";

export function Page(props: {
  title: ReactNode;
  /** Next to the title: the views of a list. */
  view?: ReactNode;
  actions?: ReactNode;
  /** The record open beside the page. */
  panel?: ReactNode;
  children: ReactNode;
}) {
  const { waiting, lists, can, setCreating } = useCrm();
  const { pathname } = useLocation();
  const at = (href: string) => ({
    href,
    current: href === "/" ? pathname === "/" : `${pathname}/`.startsWith(`${href}/`),
  });
  const press = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (!link?.pathname.endsWith(NEW_LIST) || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    setCreating({ kind: "list" });
  };
  const newList = can.write ? [{ label: "New list", icon: PlusIcon, href: NEW_LIST }] : [];
  const inLists = [
    ...lists.map((list) => ({ label: list.name, icon: ListIcon, ...at(`/lists/${list.id}`) })),
    ...newList,
  ];
  return (
    <div className="c-app" onClickCapture={press}>
      <AppFrame
        label="CRM"
        nav={[
          {
            items: [
              { label: "Today", icon: Sun01Icon, count: waiting, ...at("/") },
              { label: "Deals", icon: KanbanIcon, ...at("/deals") },
              { label: "Companies", icon: Building02Icon, ...at("/companies") },
              { label: "People", icon: UsersIcon, ...at("/people") },
              { label: "Reports", icon: ChartUpIcon, ...at("/reports") },
              ...(can.settings
                ? [{ label: "Settings", icon: Settings01Icon, ...at("/settings") }]
                : []),
            ],
          },
          ...(inLists.length ? [{ title: "Lists", items: inLists }] : []),
        ]}
        title={
          <>
            {props.title}
            {props.view}
          </>
        }
        actions={props.actions}
        bodyClassName="fg-ap-fill"
      >
        <div className="fg-ap-main fg-ap-fill">{props.children}</div>
        {props.panel}
      </AppFrame>
    </div>
  );
}
