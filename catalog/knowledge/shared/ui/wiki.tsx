// What every screen of Knowledge shares: the pages and spaces the person opens, what a new page
// does, and the words said at the bottom of the screen after an action.
import { navigate, useAction, type ResultOf } from "@stackforge/sdk/pages";
import { Toaster, useToast } from "@stackforge/ui/overlays";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  type ComponentType,
  type ReactNode,
} from "react";

import type { createPage } from "../../modules/pages/index.ts";
import type { pageTree } from "../../modules/pages/index.ts";
import type { listSpaces } from "../../modules/spaces/index.ts";
import { useKept } from "./kept.ts";
import { useNames } from "./names.tsx";
import { outline, type Outline } from "./outline.ts";
import "@stackforge/ui/styles.css";
import "./knowledge.css";

export type PageLine = ResultOf<typeof pageTree>["pages"][number];
export type SpaceLine = ResultOf<typeof listSpaces>[number];

export interface Wiki {
  ready: boolean;
  pages: PageLine[];
  page: (id: string) => PageLine | undefined;
  spaces: SpaceLine[];
  space: (id: string | null) => SpaceLine | undefined;
  /** Whether this person writes in a space; their own corner is always theirs. */
  writes: (spaceId: string | null) => boolean;
  tree: Outline<PageLine>;
  favorites: string[];
  /** Says something at the bottom of the screen, with a way back when there is one. */
  say: (title: string, undo?: () => Promise<unknown>) => void;
  /** Runs an action and says it when it could not be done; `done` is said when it was. */
  attempt: <T>(
    run: () => Promise<T>,
    done?: string | ((result: T) => string),
    undo?: (result: T) => Promise<unknown>,
  ) => Promise<T | undefined>;
  /** Writes a new page and opens it. */
  write: (at?: { space?: string | null; parent?: string | null }) => void;
}

/** What was just said: a page that opens right after says it again, its own words begin empty. */
let said: { title: string; undo: (() => Promise<unknown>) | undefined; at: number } | null = null;
const CARRIED = 1500;

const WikiContext = createContext<Wiki | null>(null);

export function useWiki(): Wiki {
  const wiki = useContext(WikiContext);
  if (!wiki) throw new Error("This screen is not inside <InWiki>.");
  return wiki;
}

export const titleOf = (page: { title: string } | undefined): string => page?.title || "Untitled";
export const pathOf = (id: string): string => `/p/${encodeURIComponent(id)}`;

function Provider({ children }: { children: ReactNode }) {
  const { me } = useNames();
  const toast = useToast();
  const read = useKept<typeof pageTree>("pages.tree", {}, { live: "pages" });
  const found = useKept<typeof listSpaces>("spaces.list", {}, { live: "pages" });
  const create = useAction<typeof createPage>("pages.create");

  const known = useMemo(() => {
    const pages = read.data?.pages ?? [];
    const spaces = found.data ?? [];
    const byId = new Map(pages.map((p) => [p.id, p]));
    const spaceById = new Map(spaces.map((s) => [s.space.id, s]));
    const tree = outline(pages, new Set(spaceById.keys()), me);
    return { pages, spaces, byId, spaceById, tree };
  }, [read.data, found.data, me]);

  const say: Wiki["say"] = (title, undo) => {
    said = { title, undo, at: Date.now() };
    const id = toast.add({
      title,
      ...(undo
        ? {
            actionProps: {
              children: "Undo",
              onClick: () => {
                said = null;
                toast.close(id);
                void attempt(undo);
              },
            },
          }
        : {}),
    });
  };
  const attempt: Wiki["attempt"] = async (run, done, undo) => {
    try {
      const result = await run();
      if (done !== undefined)
        say(typeof done === "string" ? done : done(result), undo ? () => undo(result) : undefined);
      return result;
    } catch (error) {
      const title = error instanceof Error ? error.message : "It could not be done.";
      toast.add({ title, type: "danger" });
      return undefined;
    }
  };
  useEffect(() => {
    if (said && Date.now() - said.at < CARRIED) say(said.title, said.undo);
  }, []);
  const wiki: Wiki = {
    ready: read.data !== undefined && found.data !== undefined,
    pages: known.pages,
    page: (id) => known.byId.get(id),
    spaces: known.spaces,
    space: (id) => (id === null ? undefined : known.spaceById.get(id)),
    writes: (id) =>
      id === null || ["edit", "owner"].includes(known.spaceById.get(id)?.role ?? "none"),
    tree: known.tree,
    favorites: read.data?.favorites ?? [],
    say,
    attempt,
    write: ({ space = null, parent = null } = {}) =>
      void attempt(() => create.run({ space, parent })).then((page) => {
        if (page) navigate(pathOf(page.id));
      }),
  };
  return <WikiContext value={wiki}>{children}</WikiContext>;
}

/** A page of the app, with all of the above around it. */
export function inWiki<P extends object>(Screen: ComponentType<P>): ComponentType<P> {
  return function InWiki(props: P) {
    return (
      <Toaster>
        <Provider>
          <Screen {...props} />
        </Provider>
      </Toaster>
    );
  };
}
