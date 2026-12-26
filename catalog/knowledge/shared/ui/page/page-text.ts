// The text of the page on screen, written with the others who have it open: it goes to them and to
// the server by itself.
import { useSharedText } from "@stackforge/sdk/pages";
import type { OutlineHeading } from "@stackforge/ui/outline-rail";
import type { Editor } from "@tiptap/react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { OpenBody } from "../editor/extensions.ts";
import { useWiki } from "../wiki.tsx";
import type { PageData } from "./share.tsx";
import { useThreads } from "./threads.ts";

/** How long to wait for the last words before doing without them. */
const PATIENCE = 3000;

/** `compared`: a version is shown in place of the text. */
export function usePageText(data: PageData, compared: boolean) {
  const { page } = data;
  const body = useSharedText("pages.body", page.id);
  const { status, error } = body;
  const wiki = useWiki();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [heads, setHeads] = useState<OutlineHeading[]>([]);
  const [blank, setBlank] = useState(false);
  const threads = useThreads(page.id, editor);
  const state = useRef(status);
  state.current = status;
  useEffect(() => {
    if (status === "refused") wiki.say(error?.message ?? "This page could not be saved.");
  }, [status]);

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

  /** Done when the words written here are saved. */
  const settle = useCallback(async () => {
    const until = Date.now() + PATIENCE;
    while (state.current === "saving" && Date.now() < until)
      await new Promise((done) => setTimeout(done, 50));
  }, []);

  /** The person left the title before the text was there. */
  const awaited = useRef(false);
  const enter = (now: Editor) => {
    // At once: the editor's own command waits for the next frame, and what is typed meanwhile
    // would go to the title.
    now.commands.setTextSelection(1);
    now.view.focus();
  };

  return {
    /** Null until the text was read: what the page said last is shown meanwhile. */
    body: body.doc && body.provider ? (body as OpenBody) : null,
    status,
    editor,
    heads,
    blank,
    threads,
    settle,
    ready: (now: Editor) => {
      setEditor(now);
      if (awaited.current) enter(now);
      awaited.current = false;
    },
    focus: () => {
      if (editor) return enter(editor);
      awaited.current = true;
      (document.activeElement as HTMLElement | null)?.blur();
    },
    changed: () => {
      if (editor) readText(editor);
    },
  };
}
