// The frame of every screen: the kit's workspace shell, with the pages of the wiki as its menu.
import {
  Add01Icon,
  Delete02Icon,
  Doc01Icon,
  Edit02Icon,
  Home01Icon,
  InboxIcon,
  Search01Icon,
  UserCircleIcon,
} from "@forgeron/icons";
import { Link, navigate, useLauncher, useLocation } from "@stackforge/sdk/pages";
import {
  AccountMenu,
  AppSwitcher,
  WorkspaceFoot,
  WorkspaceShell,
  type WorkspaceLink,
} from "@stackforge/ui/blocks/workspace";
import { CommandPalette } from "@stackforge/ui/command-palette";
import { IconButton } from "@stackforge/ui/identity";
import { useEffect, useState, type ReactNode } from "react";

import { Places, Tree } from "./nav.tsx";
import { useWaiting } from "./waiting.ts";
import { pathOf, titleOf, useWiki } from "./wiki.tsx";

const RouterLink: WorkspaceLink = (props) => (
  <Link to={props.href} className={props.className} aria-current={props["aria-current"]}>
    {props.children}
  </Link>
);

export function Shell(props: { title: ReactNode; actions?: ReactNode; children: ReactNode }) {
  const wiki = useWiki();
  const launcher = useLauncher();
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
      <WorkspaceShell
        wide
        label="Knowledge"
        link={RouterLink}
        bodyClassName="fg-ap-fill"
        switcher={
          <AppSwitcher
            organization={launcher?.organization.name ?? "Knowledge"}
            apps={launcher?.apps ?? []}
            current={launcher?.current ?? "knowledge"}
            hub={launcher?.hub ?? null}
          />
        }
        tools={
          <>
            <IconButton icon={Search01Icon} label="Search" onClick={() => setSearching(true)} />
            <IconButton icon={Edit02Icon} label="New page" onClick={() => wiki.write({ space })} />
          </>
        }
        nav={[{ content: <Places waiting={waiting} /> }, { content: <Tree /> }]}
        account={
          <WorkspaceFoot>
            {launcher ? (
              <AccountMenu
                wide
                person={{
                  name: launcher.person.name ?? launcher.person.email ?? "You",
                  email: launcher.person.email,
                }}
                links={
                  launcher.account
                    ? [{ label: "Your account", href: launcher.account, icon: UserCircleIcon }]
                    : []
                }
                signOut={{ label: "Sign out of every app", href: launcher.signOut }}
              />
            ) : null}
            <IconButton icon={Delete02Icon} label="Trash" onClick={() => navigate("/trash")} />
          </WorkspaceFoot>
        }
        title={props.title}
        actions={props.actions}
      >
        {props.children}
      </WorkspaceShell>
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
