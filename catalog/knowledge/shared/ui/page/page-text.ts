// The text of the page on screen: written here, saved, and replaced by what others wrote.
import type { OutlineHeading } from "@stackforge/ui/outline-rail";
import type { Editor, JSONContent } from "@tiptap/react";
import { useCallback, useEffect, useRef, useState } from "react";

import { useWiki } from "../wiki.tsx";
import { sameText, Saver, type Saving } from "./saving.ts";
import type { PageData } from "./share.tsx";
import { useThreads } from "./threads.ts";

type Doc = Editor["state"]["doc"];

/** `compared`: a version is shown in place of the text. */
export function usePageText(data: PageData, compared: boolean) {
  const { page } = data;
  const wiki = useWiki();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [heads, setHeads] = useState<OutlineHeading[]>([]);
  const [blank, setBlank] = useState(false);
  const [saving, setSaving] = useState<Saving>("saved");
  const saved = useRef<ReturnType<typeof useThreads>["saved"]>(() => {});
  const [first] = useState(data.content);
  const [saver] = useState(
    () =>
      new Saver({
        page: page.id,
        revision: data.revision,
        onState: (state, why) => {
          setSaving(state);
          if (state === "refused") wiki.say(why ?? "This page could not be saved.");
        },
        onSaved: (revision, doc) => saved.current(revision, doc),
      }),
  );
  const threads = useThreads(page.id, editor, saver);
  saved.current = threads.saved;
  /** The text as it was last given to the saver, or read from it. */
  const shown = useRef<Doc>(null);

  const readText = useCallback((now: Editor) => {
    const found: OutlineHeading[] = [];
    // The headings are the editor's own: their place in the page is their id.
    now.state.doc.forEach((node, _offset, index) => {
      if (node.type.name === "heading" && node.textContent)
        found.push({
          id: `h${index}`,
          label: node.textContent,
          level: node.attrs.level === 2 ? 1 : 2,
        });
    });
    const elements = now.view.dom.children;
    for (const { id } of found) elements[Number(id.slice(1))]?.setAttribute("id", id);
    setHeads((before) => (JSON.stringify(before) === JSON.stringify(found) ? before : found));
    setBlank(now.isEmpty);
  }, []);
  useEffect(() => {
    if (editor) readText(editor);
  }, [editor, compared, readText]);

  const load = useCallback(
    (content: unknown, revision: number) => {
      if (!editor || editor.isDestroyed) return;
      const { from } = editor.state.selection;
      const focused = editor.isFocused;
      editor.commands.setContent(content as JSONContent, { emitUpdate: false });
      if (focused) editor.commands.setTextSelection(Math.min(from, editor.state.doc.content.size));
      shown.current = editor.state.doc;
      saver.replaced(revision);
      threads.place();
      readText(editor);
    },
    [editor, saver, threads, readText],
  );
  // What others saved shows at once, unless words wait here: the saver then asks.
  useEffect(() => {
    if (data.revision > saver.revision && !saver.busy) load(data.content, data.revision);
  }, [data.revision, editor, saving]);

  // Nothing written is lost when the person leaves.
  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => {
      if (!saver.busy) return;
      void saver.flush();
      event.preventDefault();
    };
    window.addEventListener("beforeunload", leave);
    return () => {
      window.removeEventListener("beforeunload", leave);
      void saver.flush();
    };
  }, [saver]);

  return {
    first,
    editor,
    heads,
    blank,
    saving,
    saver,
    threads,
    load,
    ready: (now: Editor) => {
      shown.current = now.state.doc;
      setEditor(now);
    },
    changed: (doc: Doc) => {
      if (editor) readText(editor);
      if (shown.current && sameText(shown.current, doc)) return;
      shown.current = doc;
      saver.changed(doc);
    },
  };
}
