// Where the comments stand in the text. They are not in the text itself: the page is saved
// without them, and a line under the words follows what is written around.
import { Extension, type Editor } from "@tiptap/core";
import type { Node as Doc } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface Place {
  from: number;
  to: number;
}
interface Placed {
  places: ReadonlyMap<string, Place>;
  focus: string | null;
}

const key = new PluginKey<Placed>("anchors");

export const Anchors = Extension.create({
  name: "anchors",
  addProseMirrorPlugins: () => [
    new Plugin<Placed>({
      key,
      state: {
        init: () => ({ places: new Map(), focus: null }),
        apply(tr, before) {
          const set = tr.getMeta(key) as Partial<Placed> | undefined;
          let { places } = before;
          if (tr.docChanged) {
            const moved = new Map<string, Place>();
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

export function setPlaces(editor: Editor, places: ReadonlyMap<string, Place>): void {
  editor.view.dispatch(editor.state.tr.setMeta(key, { places }).setMeta("addToHistory", false));
}
export function setFocused(editor: Editor, focus: string | null): void {
  editor.view.dispatch(editor.state.tr.setMeta(key, { focus }).setMeta("addToHistory", false));
}

/** The words between two places, as a comment quotes them. */
export const wordsBetween = (doc: Doc, { from, to }: Place): string =>
  doc.textBetween(from, to, " ", " ").trim();

/** Where these words are in a text that changed: in one block, the closest to where they were. */
function findWords(doc: Doc, words: string, near: number): Place | null {
  if (words === "") return null;
  let best: Place | null = null;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // Inside a block, a place in the text is a place in the document: a name counts for one.
    const text = node.textBetween(0, node.content.size, " ", " ");
    for (let at = text.indexOf(words); at !== -1; at = text.indexOf(words, at + 1)) {
      const from = pos + 1 + at;
      if (best === null || Math.abs(from - near) < Math.abs(best.from - near))
        best = { from, to: from + words.length };
    }
    return false;
  });
  return best;
}

export interface Said {
  id: string;
  quote: string | null;
  anchor: { from: number; to: number; revision: number } | null;
}

/** Where a comment stands in this text: where it was saved, or where its words are now. */
export function placeOf(doc: Doc, said: Said, revision: number): Place | null {
  const { anchor, quote } = said;
  if (quote === null) return null;
  if (anchor?.revision === revision && anchor.to <= doc.content.size && anchor.from < anchor.to)
    return { from: anchor.from, to: anchor.to };
  return findWords(doc, quote, anchor?.from ?? 0);
}
