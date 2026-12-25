// The text of a page, always ready to be written: the menu typed with /, the names typed with @,
// the bar over a selection, the handle beside a block, the keys above a phone's keyboard.
import { Comment01Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import type { Node as Doc } from "@tiptap/pm/model";
import { EditorContent, useEditor, type Editor, type JSONContent } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { useEffect, useMemo, useState } from "react";

import { useWiki } from "../wiki.tsx";
import { writing } from "./extensions.ts";
import { Handle } from "./handle.tsx";
import { waiting } from "./nodes.tsx";
import { FormatBar, LinkBox, PhoneKeys } from "./toolbar.tsx";
import { book, TypedMenu } from "./typed.tsx";

export interface PageEditorProps {
  page: string;
  content: unknown;
  editable: boolean;
  canComment: boolean;
  onChange: (doc: Doc) => void;
  onReady: (editor: Editor) => void;
  onComment: () => void;
}

const asBlocks = (files: readonly File[]): JSONContent[] =>
  files.map((file) => {
    waiting.set(file.name, file);
    return { type: "file", attrs: { name: file.name } };
  });

export function PageEditor(props: PageEditorProps) {
  const { page, editable, canComment, onComment } = props;
  const wiki = useWiki();
  book.pages = wiki.pages;
  const extensions = useMemo(() => writing(page), [page]);
  const editor: Editor = useEditor({
    extensions,
    content: props.content as JSONContent,
    editable,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: "k-text", "aria-label": "Text of the page" },
      handlePaste: (_view, event) => take([...(event.clipboardData?.files ?? [])]),
      handleDrop: (view, event, _slice, moved) =>
        !moved &&
        take(
          [...(event.dataTransfer?.files ?? [])],
          view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos,
        ),
    },
    onUpdate: ({ editor: now }) => props.onChange(now.state.doc),
  });
  function take(files: File[], at = editor.state.selection.to): boolean {
    if (files.length === 0 || !editor.isEditable) return false;
    editor.chain().insertContentAt(at, asBlocks(files)).run();
    return true;
  }
  const [touch] = useState(() => window.matchMedia("(max-width: 760px)").matches);
  const [linking, setLinking] = useState(false);
  const scroller = editor.isInitialized ? undefined : undefined;
  useEffect(() => props.onReady(editor), [editor]);
  useEffect(() => editor.setEditable(editable, false), [editor, editable]);

  return (
    <>
      {editable && !touch ? <Handle editor={editor} onComment={onComment} /> : null}
      <EditorContent editor={editor} />
      <BubbleMenu
        editor={editor}
        options={{
          placement: "top",
          offset: 8,
          // Inside the page: the scroller cuts what leaves it.
          shift: { padding: 8, boundary: scroller },
          onHide: () => setLinking(false),
        }}
        shouldShow={({ editor: now, state, view, element }) => {
          const { from, to, empty } = state.selection;
          return (
            (editable || canComment) &&
            (view.hasFocus() || element.contains(document.activeElement)) &&
            !empty &&
            !now.isActive("file") &&
            !now.isActive("codeBlock") &&
            state.doc.textBetween(from, to).trim() !== ""
          );
        }}
      >
        {linking ? (
          <LinkBox editor={editor} onDone={() => setLinking(false)} />
        ) : editable ? (
          <FormatBar
            editor={editor}
            onLink={() => setLinking(true)}
            {...(canComment ? { onComment } : {})}
          />
        ) : (
          <div className="k-bubble">
            <Button
              size="sm"
              variant="ghost"
              onMouseDown={(event) => event.preventDefault()}
              onClick={onComment}
            >
              <Icon icon={Comment01Icon} size={12} variant="mono" />
              Comment
            </Button>
          </div>
        )}
      </BubbleMenu>
      {touch && editable ? <PhoneKeys editor={editor} /> : null}
      <TypedMenu />
    </>
  );
}
