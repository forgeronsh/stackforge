// The comments of the page on screen: what was said, where its words are in the text, and the one
// being written.
import { action, useAction, useQuery, type ResultOf } from "@stackforge/sdk/pages";
import type { Node as Doc } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";

import type {
  addComment,
  deleteComment,
  listComments,
  placeComments,
  settleComment,
} from "../../../modules/comments/index.ts";
import {
  placeOf,
  placesIn,
  setFocused,
  setPlaces,
  wordsBetween,
  type Place,
} from "../editor/anchors.ts";
import { useWiki } from "../wiki.tsx";
import type { Saver } from "./saving.ts";

export type Thread = ResultOf<typeof listComments>[number];
export const DRAFT = "draft";

export interface Threads {
  open: Thread[];
  settled: Thread[];
  focus: string | null;
  setFocus: (id: string | null) => void;
  /** The words a comment is being written about. */
  draft: string | null;
  start: () => boolean;
  drop: () => void;
  /** Answers a thread, comments the words chosen (`DRAFT`) or the whole page (null). */
  send: (to: string | null, body: string) => Promise<boolean>;
  settle: (thread: Thread, on: boolean) => void;
  remove: (comment: string) => void;
  /** Whether its words are still in the text. */
  placed: (id: string) => boolean;
  /** Finds the words again in a text that was just loaded. */
  place: () => void;
  /** Says where the words are, once their text is saved. */
  saved: (revision: number, doc: Doc) => void;
}

export function useThreads(page: string, editor: Editor | null, saver: Saver): Threads {
  const wiki = useWiki();
  const list = useQuery<typeof listComments>(
    "comments.list",
    { page },
    { live: { channel: "page", key: page } },
  );
  const add = useAction<typeof addComment>("comments.add");
  const settle = useAction<typeof settleComment>("comments.settle");
  const remove = useAction<typeof deleteComment>("comments.delete");
  const [focus, setFocus] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [, redraw] = useState(0);
  const all = list.data ?? [];
  const open = all.filter((t) => t.settledAt === null);
  const latest = useRef(open);
  latest.current = open;

  const place = () => {
    if (!editor || editor.isDestroyed) return;
    const before = placesIn(editor);
    const next = new Map<string, Place>();
    const kept = before.get(DRAFT);
    if (kept) next.set(DRAFT, kept);
    for (const said of latest.current) {
      const at = before.get(said.id) ?? placeOf(editor.state.doc, said, saver.revision);
      if (at) next.set(said.id, at);
    }
    setPlaces(editor, next);
    redraw((n) => n + 1);
  };
  useEffect(place, [editor, list.data]);
  useEffect(() => {
    if (editor && !editor.isDestroyed) setFocused(editor, focus);
  }, [editor, focus]);

  const drop = () => {
    if (editor) {
      const places = new Map(placesIn(editor));
      places.delete(DRAFT);
      setPlaces(editor, places);
    }
    setDraft(null);
    setFocus(null);
  };

  return {
    open,
    settled: all.filter((t) => t.settledAt !== null),
    focus,
    setFocus,
    draft,
    start() {
      if (!editor) return false;
      const { from, to } = editor.state.selection;
      const words = wordsBetween(editor.state.doc, { from, to });
      if (words === "") return false;
      setPlaces(editor, new Map(placesIn(editor)).set(DRAFT, { from, to }));
      // The words are marked from now on: the selection and its bar step aside.
      editor.commands.setTextSelection(to);
      setDraft(words.slice(0, 500));
      setFocus(DRAFT);
      return true;
    },
    drop,
    async send(to, body) {
      const sent = await wiki.attempt(async () => {
        if (to !== DRAFT) return add.run({ page, body, ...(to ? { thread: to } : {}) });
        await saver.flush();
        const at = editor ? placesIn(editor).get(DRAFT) : undefined;
        const anchor = at ? { ...at, revision: saver.revision } : null;
        return add.run({ page, body, quote: draft, anchor });
      });
      if (sent && to === DRAFT) {
        drop();
        setFocus(sent.id);
      }
      return sent !== undefined;
    },
    settle(thread, on) {
      void wiki.attempt(
        () => settle.run({ comment: thread.id, on }),
        on ? "Comment settled" : "Comment open again",
        () => settle.run({ comment: thread.id, on: !on }),
      );
      if (on) setFocus(null);
    },
    remove: (comment) => void wiki.attempt(() => remove.run({ comment }), "Comment deleted"),
    placed: (id) => editor !== null && placesIn(editor).has(id),
    place,
    saved(revision, doc) {
      // Written further since: the next save says it.
      if (!editor || editor.isDestroyed || editor.state.doc !== doc) return;
      const now = placesIn(editor);
      const places = latest.current
        .filter((t) => t.quote !== null)
        .map(({ id }) => {
          const at = now.get(id);
          return { comment: id, anchor: at ? { ...at, revision } : null };
        });
      if (places.length > 0)
        action<typeof placeComments>("comments.place", { page, places }).catch(() => {});
    },
  };
}
