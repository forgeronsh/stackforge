// Where the comments stand in the text. They are not in the text itself: a line under the words
// follows them, whoever writes around. Between two people a place is said by the letters it holds to
// (Yjs), never by a count, which changes under the hands of the other.
import { Extension, type Editor } from "@tiptap/core";
import type { Node as Doc } from "@tiptap/pm/model";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";

export interface Place {
  from: number;
  to: number;
}
/** The letters a place starts and ends with, as the comment keeps them. */
export interface Anchor {
  start: string;
  end: string;
}
interface Placed {
  places: ReadonlyMap<string, Place>;
  /** The same places, held to their letters. */
  held: ReadonlyMap<string, Anchor>;
  focus: string | null;
}

const key = new PluginKey<Placed>("anchors");

interface Sync {
  doc: Y.Doc;
  type: Y.XmlFragment;
  binding: { mapping: Parameters<typeof absolutePositionToRelativePosition>[2] } | null;
}
const syncOf = (state: EditorState) => {
  const sync = ySyncPluginKey.getState(state) as Sync | undefined;
  return sync?.binding ? { ...sync, mapping: sync.binding.mapping } : null;
};

function holdOf(state: EditorState, { from, to }: Place): Anchor | null {
  const sync = syncOf(state);
  if (!sync) return null;
  const at = (pos: number) => absolutePositionToRelativePosition(pos, sync.type, sync.mapping);
  // A place holds to the letter before it. The start holds to the first letter of the words, so
  // that what is written just before them stays out.
  const start = { ...(Y.relativePositionToJSON(at(from + 1)) as object), assoc: 0 };
  const anchor = { start: JSON.stringify(start), end: JSON.stringify(at(to)) };
  const found = placeAt(state, anchor);
  return found?.from === from && found.to === to
    ? anchor
    : { ...anchor, start: JSON.stringify(at(from)) };
}

/** Where the words of an anchor are now; null when they are gone. */
function placeAt(state: EditorState, anchor: Anchor): Place | null {
  const sync = syncOf(state);
  if (!sync) return null;
  const find = (kept: string) =>
    relativePositionToAbsolutePosition(
      sync.doc,
      sync.type,
      Y.createRelativePositionFromJSON(JSON.parse(kept)),
      sync.mapping,
    );
  try {
    const from = find(anchor.start);
    const to = find(anchor.end);
    return from !== null && to !== null && from < to && to <= state.doc.content.size
      ? { from, to }
      : null;
  } catch {
    // The anchor of another text, or not one.
    return null;
  }
}

/** Holds the places to their letters; words that are gone keep theirs, for when they come back. */
function holdAll(state: EditorState, { places, held }: Placed): Placed["held"] {
  const next = new Map(held);
  for (const [id, place] of places) {
    const anchor = holdOf(state, place);
    if (anchor) next.set(id, anchor);
  }
  return next;
}

export const Anchors = Extension.create({
  name: "anchors",
  addProseMirrorPlugins: () => [
    new Plugin<Placed>({
      key,
      state: {
        init: () => ({ places: new Map(), held: new Map(), focus: null }),
        apply(tr, before, _old, state) {
          const set = tr.getMeta(key) as Partial<Placed> | undefined;
          let { places } = before;
          if (tr.docChanged) {
            const moved = new Map<string, Place>();
            // What the others write replaces the text whole: only the letters say where.
            if (isChangeOrigin(tr))
              for (const [id, anchor] of before.held) {
                const place = placeAt(state, anchor);
                if (place) moved.set(id, place);
              }
            else
              for (const [id, place] of places) {
                const from = tr.mapping.map(place.from, 1);
                const to = tr.mapping.map(place.to, -1);
                if (from < to) moved.set(id, { from, to });
              }
            places = moved;
          }
          return set || places !== before.places ? { ...before, places, ...set } : before;
        },
      },
      // Once Yjs has what this person wrote, the places hold to its letters.
      view: () => ({
        update(view, old) {
          const now = key.getState(view.state)!;
          if (now.places.size > 0 && now.places !== key.getState(old)?.places)
            now.held = holdAll(view.state, now);
        },
      }),
      props: {
        decorations(state) {
          const { places, focus } = key.getState(state)!;
          return DecorationSet.create(
            state.doc,
            [...places].map(([id, { from, to }]) =>
              Decoration.inline(from, to, {
                class: id === focus ? "k-said k-said-on" : "k-said",
                "data-comment": id,
              }),
            ),
          );
        },
      },
    }),
  ],
});

export const placesIn = (editor: Editor): ReadonlyMap<string, Place> =>
  key.getState(editor.state)?.places ?? new Map();

/** Puts the comments at these places, and no other. */
export function setPlaces(editor: Editor, places: ReadonlyMap<string, Place>): void {
  const held = new Map([...key.getState(editor.state)!.held].filter(([id]) => places.has(id)));
  editor.view.dispatch(
    editor.state.tr.setMeta(key, { places, held }).setMeta("addToHistory", false),
  );
}
/** The letters the comment `id` holds to. */
export const anchorOf = (editor: Editor, id: string): Anchor | null =>
  key.getState(editor.state)?.held.get(id) ?? null;
export function setFocused(editor: Editor, focus: string | null): void {
  editor.view.dispatch(editor.state.tr.setMeta(key, { focus }).setMeta("addToHistory", false));
}

/** The words between two places, as a comment quotes them. */
export const wordsBetween = (doc: Doc, { from, to }: Place): string =>
  doc.textBetween(from, to, " ", " ").trim();

/** The first place of these words, in one block. */
function findWords(doc: Doc, words: string): Place | null {
  let found: Place | null = null;
  if (words === "") return null;
  doc.descendants((node, pos) => {
    if (found !== null || !node.isTextblock) return found === null;
    // Inside a block, a place in the text is a place in the document: a name counts for one.
    const at = node.textBetween(0, node.content.size, " ", " ").indexOf(words);
    if (at !== -1) found = { from: pos + 1 + at, to: pos + 1 + at + words.length };
    return false;
  });
  return found;
}

export interface Said {
  id: string;
  quote: string | null;
  letters: Anchor | null;
}

/** Where a comment stands in the text: at its letters, or where its words are said again. */
export function placeOf({ state }: Editor, { letters, quote }: Said): Place | null {
  if (quote === null) return null;
  return (letters && placeAt(state, letters)) ?? findWords(state.doc, quote);
}
