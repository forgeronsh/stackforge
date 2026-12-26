// The title of a page, written in place.
import { useAction } from "@stackforge/sdk/pages";
import { useEffect, useRef } from "react";

import { useWiki } from "../wiki.tsx";
import type { updatePage } from "../../../modules/pages/index.ts";

const PAUSE = 700;

export function PageTitle(props: {
  page: { id: string; title: string };
  editable: boolean;
  onEnter: () => void;
}) {
  const { page, editable, onEnter } = props;
  const wiki = useWiki();
  const update = useAction<typeof updatePage>("pages.update");
  const box = useRef<HTMLHeadingElement>(null);
  const kept = useRef(page.title);
  /** What the person wrote; null until they do. The element is gone when the page is left. */
  const written = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const save = () => {
    clearTimeout(timer.current);
    if (written.current === null) return;
    const title = written.current.replaceAll(/\s+/g, " ").trim().slice(0, 200);
    if (title === kept.current) return;
    kept.current = title;
    void wiki.attempt(() => update.run({ page: page.id, title }));
  };
  const latest = useRef(save);
  latest.current = save;

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    element.textContent = page.title;
    // A new page starts by its name.
    if (page.title === "" && editable) element.focus();
    return () => latest.current();
  }, []);
  useEffect(() => {
    if (!box.current || page.title === kept.current || document.activeElement === box.current)
      return;
    kept.current = page.title;
    written.current = null;
    box.current.textContent = page.title;
  }, [page.title]);

  return (
    <h1
      ref={box}
      className="k-title"
      contentEditable={editable ? "plaintext-only" : false}
      suppressContentEditableWarning
      role={editable ? "textbox" : undefined}
      aria-label={editable ? "Title" : undefined}
      data-placeholder="Untitled"
      onInput={(event) => {
        // A line left by the browser would hide the placeholder.
        if (!event.currentTarget.textContent) event.currentTarget.textContent = "";
        written.current = event.currentTarget.textContent;
        clearTimeout(timer.current);
        timer.current = setTimeout(save, PAUSE);
      }}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== "ArrowDown") return;
        event.preventDefault();
        save();
        onEnter();
      }}
    />
  );
}
