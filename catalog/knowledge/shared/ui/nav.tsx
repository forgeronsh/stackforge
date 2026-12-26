// The menu: favorites, the pages of each space as a tree, what is shared with the person and what
// is only theirs. A page is moved by dragging it: onto another page to go under it, onto its top
// edge to go before it.
import {
  Add01Icon,
  Delete02Icon,
  Home01Icon,
  InboxIcon,
  MoreIcon,
  Settings01Icon,
} from "@forgeron/icons";
import { navigate, useAction, useLocation } from "@stackforge/sdk/pages";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { IconButton } from "@stackforge/ui/identity";
import { useEffect, useState, type DragEvent, type ReactNode } from "react";

import type { movePage } from "../../modules/pages/index.ts";
import { Row, useOpen } from "./nav-row.tsx";
import { NewSpace } from "./new-space.tsx";
import { pathOf, titleOf, useWiki, type PageLine, type SpaceLine } from "./wiki.tsx";

/** The first two places: `WorkspaceShell` draws the rest from {@link Tree}. */
export function Places({ waiting }: { waiting: number }) {
  const { pathname } = useLocation();
  return (
    <>
      <Row to="/" label="Home" icon={Home01Icon} on={pathname === "/"} />
      <Row to="/inbox" label="Inbox" icon={InboxIcon} count={waiting} on={pathname === "/inbox"} />
    </>
  );
}

export function Tree() {
  const wiki = useWiki();
  const { pathname } = useLocation();
  const open = useOpen();
  const move = useAction<typeof movePage>("pages.move");
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; into: boolean } | null>(null);
  const [adding, setAdding] = useState(false);

  // The tree always shows the page you are on.
  const here = pathname.startsWith("/p/") ? decodeURIComponent(pathname.slice(3)) : null;
  const page = here === null ? undefined : wiki.page(here);
  const above = here === null ? [] : wiki.tree.above(here);
  const path = [...(page?.spaceId ? [page.spaceId] : []), ...above.map((p) => p.id)].join(" ");
  useEffect(() => {
    if (path) open.show(path.split(" "));
  }, [path]);

  const put = (
    id: string,
    to: { space: string | null; parent: string | null; before?: string },
  ) => {
    const from = wiki.page(id);
    if (!from) return;
    const { spaceId, parentId } = from;
    const siblings =
      parentId && wiki.page(parentId)
        ? wiki.tree.under(parentId)
        : spaceId
          ? wiki.tree.top(spaceId)
          : wiki.tree.own;
    const after = siblings[siblings.findIndex((p) => p.id === id) + 1]?.id;
    void wiki.attempt(
      () => move.run({ page: id, ...to }),
      "Moved",
      () =>
        move.run({
          page: id,
          space: spaceId,
          parent: parentId,
          ...(after ? { before: after } : {}),
        }),
    );
  };
  const inside = (id: string, root: string): boolean =>
    id === root || wiki.tree.above(id).some((p) => p.id === root);
  const target = (id: string, canBefore: boolean, dropped: (into: boolean) => void) => ({
    over: (event: DragEvent) => {
      if (dragged === null || inside(id, dragged)) return;
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      const into = !canBefore || event.clientY > box.top + box.height / 3;
      if (drop?.id !== id || drop.into !== into) setDrop({ id, into });
    },
    drop: (event: DragEvent) => {
      event.preventDefault();
      dropped(drop?.into ?? true);
      setDragged(null);
      setDrop(null);
    },
    end: () => {
      setDragged(null);
      setDrop(null);
    },
    mark: drop?.id === id ? (drop.into ? ("into" as const) : ("before" as const)) : undefined,
  });

  const branch = (p: PageLine, depth: number): ReactNode => {
    const kids = wiki.tree.under(p.id);
    const writes = wiki.writes(p.spaceId);
    return (
      <div key={p.id}>
        <Row
          to={pathOf(p.id)}
          label={titleOf(p)}
          depth={depth}
          on={here === p.id}
          {...(kids.length ? { twist: { open: open.has(p.id), flip: () => open.flip(p.id) } } : {})}
          {...(writes
            ? {
                end: (
                  <IconButton
                    icon={Add01Icon}
                    label={`New page in ${titleOf(p)}`}
                    size="sm"
                    onClick={() => wiki.write({ space: p.spaceId, parent: p.id })}
                  />
                ),
                drag: {
                  start: (event: DragEvent) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", titleOf(p));
                    setDragged(p.id);
                  },
                  ...target(p.id, true, (into) => {
                    if (dragged === null) return;
                    const parent = into ? p.id : p.parentId;
                    put(dragged, {
                      space: p.spaceId,
                      parent,
                      ...(into ? {} : { before: p.id }),
                    });
                    if (into) open.show([p.id]);
                  }),
                },
              }
            : {})}
        />
        {kids.length && open.has(p.id) ? kids.map((k) => branch(k, depth + 1)) : null}
      </div>
    );
  };

  const space = ({ space: s, role }: SpaceLine) => {
    const tops = wiki.tree.top(s.id);
    const manages = role === "owner" || role === null;
    const at = `/s/${encodeURIComponent(s.id)}`;
    return (
      <div key={s.id}>
        <Row
          to={at}
          label={s.name}
          on={pathname === at || pathname === `${at}/settings`}
          twist={{ open: open.has(s.id), flip: () => open.flip(s.id) }}
          {...(wiki.writes(s.id) || manages
            ? {
                end: (
                  <>
                    {manages ? (
                      <ActionMenu
                        align="start"
                        label={s.name}
                        trigger={<IconButton icon={MoreIcon} label={`${s.name}: more`} size="sm" />}
                        onSelect={() => navigate(`${at}/settings`)}
                        items={[{ id: "settings", label: "Settings", icon: Settings01Icon }]}
                      />
                    ) : null}
                    {wiki.writes(s.id) ? (
                      <IconButton
                        icon={Add01Icon}
                        label={`New page in ${s.name}`}
                        size="sm"
                        onClick={() => wiki.write({ space: s.id })}
                      />
                    ) : null}
                  </>
                ),
              }
            : {})}
          {...(wiki.writes(s.id)
            ? {
                drag: {
                  start: (event: DragEvent) => event.preventDefault(),
                  ...target(s.id, false, () => {
                    if (dragged === null) return;
                    put(dragged, { space: s.id, parent: null });
                    open.show([s.id]);
                  }),
                },
              }
            : {})}
        />
        {open.has(s.id) ? tops.map((p) => branch(p, 1)) : null}
      </div>
    );
  };

  const favorites = wiki.favorites.map(wiki.page).filter((p) => p !== undefined);
  return (
    <>
      {favorites.length ? (
        <>
          <div className="fg-nav-l">Favorites</div>
          {favorites.map((p) => (
            <Row key={p.id} to={pathOf(p.id)} label={titleOf(p)} />
          ))}
        </>
      ) : null}
      <div className="fg-nav-l k-nav-l">
        Spaces
        <IconButton icon={Add01Icon} label="New space" size="sm" onClick={() => setAdding(true)} />
      </div>
      {wiki.spaces.map(space)}
      {wiki.tree.shared.length ? (
        <>
          <div className="fg-nav-l">Shared with you</div>
          {wiki.tree.shared.map((p) => branch(p, 0))}
        </>
      ) : null}
      <div className="fg-nav-l k-nav-l">
        Private
        <IconButton
          icon={Add01Icon}
          label="New private page"
          size="sm"
          onClick={() => wiki.write()}
        />
      </div>
      {wiki.tree.own.map((p) => branch(p, 0))}
      <div className="k-nav-z">
        <Row to="/trash" label="Trash" icon={Delete02Icon} on={pathname === "/trash"} />
      </div>
      {adding ? <NewSpace onClose={() => setAdding(false)} /> : null}
    </>
  );
}
