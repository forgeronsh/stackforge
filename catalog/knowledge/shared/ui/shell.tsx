// The frame of every screen: the frame of every app, with the pages of the wiki as its menu.
import {
  Add01Icon,
  Delete02Icon,
  Doc01Icon,
  Edit02Icon,
  Home01Icon,
  InboxIcon,
  Search01Icon,
} from "@forgeron/icons";
import { navigate, useLocation } from "@stackforge/sdk/pages";
import { CommandPalette } from "@stackforge/ui/command-palette";
import { AppFrame } from "@stackforge/ui/frame";
import { IconButton } from "@stackforge/ui/identity";
import { useEffect, useState, type ReactNode } from "react";

import { Places, Tree } from "./nav.tsx";
import { useWaiting } from "./waiting.ts";
import { pathOf, titleOf, useWiki } from "./wiki.tsx";

export function Shell(props: { title: ReactNode; actions?: ReactNode; children: ReactNode }) {
  const wiki = useWiki();
  const waiting = useWaiting().data?.length ?? 0;
  const { pathname } = useLocation();
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      setSearching((open) => !open);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  // A new page goes where the person is, when they write there.
  const here = pathname.startsWith("/p/")
    ? wiki.page(decodeURIComponent(pathname.slice(3)))?.spaceId
    : pathname.startsWith("/s/")
      ? decodeURIComponent(pathname.split("/")[2]!)
      : null;
  const space = here && wiki.writes(here) ? here : null;

  return (
    <>
      <AppFrame
        wide
        label="Knowledge"
        bodyClassName="fg-ap-fill"
        tools={
          <>
            <IconButton icon={Search01Icon} label="Search" onClick={() => setSearching(true)} />
            <IconButton icon={Edit02Icon} label="New page" onClick={() => wiki.write({ space })} />
          </>
        }
        nav={[{ content: <Places waiting={waiting} /> }, { content: <Tree /> }]}
        title={props.title}
        actions={props.actions}
      >
        {props.children}
      </AppFrame>
      <CommandPalette
        open={searching}
        onOpenChange={setSearching}
        label="Search"
        placeholder="Find a page"
        onSelect={(id) => (id === "new" ? wiki.write({ space }) : navigate(id))}
        groups={[
          {
            label: "Pages",
            items: wiki.pages.map((p) => ({
              id: pathOf(p.id),
              label: titleOf(p),
              icon: Doc01Icon,
              hint: wiki.space(p.spaceId)?.space.name ?? "",
            })),
          },
          {
            label: "Go to",
            items: [
              { id: "new", label: "New page", icon: Add01Icon },
              { id: "/", label: "Home", icon: Home01Icon },
              { id: "/inbox", label: "Inbox", icon: InboxIcon },
              { id: "/trash", label: "Trash", icon: Delete02Icon },
              ...wiki.spaces.map(({ space: s }) => ({
                id: `/s/${encodeURIComponent(s.id)}`,
                label: s.name,
                icon: Doc01Icon,
              })),
            ],
          },
        ]}
      />
    </>
  );
}
