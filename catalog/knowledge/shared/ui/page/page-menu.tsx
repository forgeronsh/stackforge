// Everything else one does with a page, behind the three dots.
import {
  Comment01Icon,
  Delete02Icon,
  Download01Icon,
  HistoryIcon,
  InformationCircleIcon,
  Link01Icon,
  LockIcon,
  MoreIcon,
  MoveIcon,
  PencilEdit02Icon,
  StarFillIcon,
  StarIcon,
  Table01Icon,
  UserMultipleIcon,
} from "@forgeron/icons";
import { navigate, query, useAction } from "@stackforge/sdk/pages";
import { ActionMenu, type ActionMenuEntry } from "@stackforge/ui/action-menu";
import { IconButton } from "@stackforge/ui/identity";

import { useNames } from "../names.tsx";
import { useWiki } from "../wiki.tsx";
import type {
  favoritePage,
  movePage,
  readPage,
  restorePage,
  trashPage,
  unpublishPage,
  updatePage,
} from "../../../modules/pages/index.ts";
import { copyLink, type PageData } from "./share.tsx";

export type PanelName = "comments" | "history" | "details";
const PRIVATE = "private";

export function useFavorite(page: string) {
  const wiki = useWiki();
  const favorite = useAction<typeof favoritePage>("pages.favorite");
  const on = wiki.favorites.includes(page);
  return { on, flip: () => void wiki.attempt(() => favorite.run({ page, on: !on })) };
}

export function PageMenu(props: {
  data: PageData;
  onPanel: (panel: PanelName) => void;
  onAsk: () => void;
  /** Saves what is being written, before the page is read elsewhere. */
  settle: () => Promise<void>;
}) {
  const { data, onPanel, onAsk, settle } = props;
  const { page, can } = data;
  const wiki = useWiki();
  const names = useNames();
  const move = useAction<typeof movePage>("pages.move");
  const update = useAction<typeof updatePage>("pages.update");
  const trash = useAction<typeof trashPage>("pages.trash");
  const restore = useAction<typeof restorePage>("pages.restore");
  const unpublish = useAction<typeof unpublishPage>("pages.unpublish");
  const star = useFavorite(page.id);
  const { id } = page;

  const markdown = async () => {
    await settle();
    const { markdown: text } = await query<typeof readPage>("pages.read", { page: id });
    return `# ${page.title || "Untitled"}\n\n${text}`;
  };
  const save = (text: string) => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
    link.download = `${(page.title || "Untitled").replaceAll(/[/\\:*?"<>|]+/g, " ")}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  const goTo = (place: string) => {
    const space = place === PRIVATE ? null : place;
    const back = { space: page.spaceId, parent: page.parentId };
    void wiki.attempt(
      () => move.run({ page: id, space }),
      `Moved to ${space === null ? "your private pages" : wiki.space(space)?.space.name}`,
      () => move.run({ page: id, ...back }),
    );
  };
  const remove = async () => {
    await settle();
    const done = await wiki.attempt(
      async () => {
        await trash.run({ page: id });
        return true;
      },
      "Moved to the trash",
      () => restore.run({ page: id }),
    );
    if (done) navigate(page.spaceId ? `/s/${encodeURIComponent(page.spaceId)}` : "/");
  };

  const act = (chosen: string) => {
    const [name, place = ""] = chosen.split(/:(.*)/s);
    switch (name) {
      case "comments":
      case "history":
      case "details":
        return onPanel(name);
      case "star":
        return star.flip();
      case "link":
        return void wiki.attempt(copyLink, "Link copied");
      case "read":
        return onAsk();
      case "to":
        return goTo(place);
      case "copy":
        return void wiki.attempt(
          async () => navigator.clipboard.writeText(await markdown()),
          "Page copied",
        );
      case "file":
        return void wiki.attempt(async () => save(await markdown()));
      case "print":
        return window.print();
      case "table":
        return void wiki.attempt(() =>
          update.run({
            page: id,
            collection: page.collection ? null : { label: "Kind", options: [] },
          }),
        );
      case "lock":
        return void settle().then(() =>
          wiki.attempt(() => update.run({ page: id, locked: !page.locked })),
        );
      case "draft":
        return void wiki.attempt(() => unpublish.run({ page: id }), "A draft again");
      case "delete":
        return void remove();
    }
  };

  const places = [
    ...wiki.spaces
      .filter(({ space }) => space.id !== page.spaceId && wiki.writes(space.id))
      .map(({ space }) => ({ id: `to:${space.id}`, label: space.name })),
    ...(page.spaceId !== null && page.ownerId === names.me
      ? [{ id: `to:${PRIVATE}`, label: "Private" }]
      : []),
  ];
  const items: ActionMenuEntry[] = [
    {
      id: "star",
      label: star.on ? "Remove from favorites" : "Add to favorites",
      icon: star.on ? StarFillIcon : StarIcon,
    },
    { id: "comments", label: "Comments", icon: Comment01Icon },
    { id: "history", label: "History", icon: HistoryIcon },
    { id: "details", label: "Details", icon: InformationCircleIcon },
    { separator: true },
    { id: "link", label: "Copy link", icon: Link01Icon },
    ...(can.write && page.status === "published"
      ? [{ id: "read", label: "Ask people to read it", icon: UserMultipleIcon }]
      : []),
    ...(can.govern && places.length > 0
      ? [{ id: "move", label: "Move to", icon: MoveIcon, items: places }]
      : []),
    {
      id: "export",
      label: "Export",
      icon: Download01Icon,
      items: [
        { id: "copy", label: "Copy as Markdown" },
        { id: "file", label: "Markdown file" },
        { id: "print", label: "Print, or save as PDF" },
      ],
    },
    ...(can.write
      ? [
          {
            id: "table",
            label: page.collection ? "Hide the pages under it" : "Show the pages under it",
            icon: Table01Icon,
          },
          { id: "lock", label: page.locked ? "Unlock" : "Lock", icon: LockIcon },
        ]
      : []),
    ...(can.govern
      ? [
          ...(page.status === "draft"
            ? []
            : [
                {
                  id: "draft",
                  label:
                    page.status === "review" ? "Take the request back" : "Make it a draft again",
                  icon: PencilEdit02Icon,
                },
              ]),
          { separator: true as const },
          { id: "delete", label: "Move to trash", icon: Delete02Icon, danger: true },
        ]
      : []),
  ];
  return (
    <ActionMenu
      align="end"
      label="Page"
      onSelect={act}
      items={items}
      trigger={<IconButton icon={MoreIcon} label="More" size="sm" />}
    />
  );
}
