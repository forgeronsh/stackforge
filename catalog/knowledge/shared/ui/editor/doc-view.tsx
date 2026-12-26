// A text to read, drawn as the page draws it.
import { EditorContent, useEditor, type JSONContent } from "@tiptap/react";
import { useEffect } from "react";

import { reading } from "./extensions.ts";

export function DocView({ content, label }: { content: unknown; label: string }) {
  const editor = useEditor({
    extensions: reading,
    content: content as JSONContent,
    editable: false,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: { attributes: { class: "k-text", "aria-label": label } },
  });
  const json = JSON.stringify(content);
  useEffect(() => {
    if (JSON.stringify(editor.getJSON()) !== json)
      editor.commands.setContent(JSON.parse(json) as JSONContent, { emitUpdate: false });
  }, [editor, json]);
  return <EditorContent editor={editor} />;
}
