// The handle beside a block: add one below, move it, turn it into another, comment it.
import {
  Add01Icon,
  Comment01Icon,
  Copy01Icon,
  Delete02Icon,
  GripVerticalIcon,
  PencilEdit02Icon,
} from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { IconButton } from "@stackforge/ui/identity";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import type { Editor } from "@tiptap/react";
import { useState } from "react";

import { KINDS, turnInto } from "./blocks.ts";

export function Handle({ editor, onComment }: { editor: Editor; onComment: () => void }) {
  const [on, setOn] = useState<{ pos: number; text: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const act = (id: string) => {
    const node = on && editor.state.doc.nodeAt(on.pos);
    if (!on || !node) return;
    const end = on.pos + node.nodeSize;
    const chain = editor.chain().focus();
    if (id === "delete") chain.deleteRange({ from: on.pos, to: end }).run();
    else if (id === "copy") chain.insertContentAt(end, node.toJSON()).run();
    else if (id === "comment") {
      chain.setTextSelection({ from: on.pos + 1, to: end - 1 }).run();
      onComment();
    } else {
      chain.setTextSelection(on.pos + 1).run();
      turnInto(editor, id);
    }
  };
  const add = () => {
    const node = on && editor.state.doc.nodeAt(on.pos);
    if (!on || !node) return;
    const end = on.pos + node.nodeSize;
    editor
      .chain()
      .focus()
      .insertContentAt(end, { type: "paragraph" })
      .setTextSelection(end + 1)
      .insertContent("/")
      .run();
  };
  return (
    <DragHandle
      editor={editor}
      className="k-handle"
      onNodeChange={({ node, pos }) => {
        if (open) return;
        setOn(node ? { pos, text: node.isTextblock || node.type.name.endsWith("List") } : null);
      }}
    >
      <IconButton icon={Add01Icon} label="Add a block below" size="sm" onClick={add} />
      <ActionMenu
        align="start"
        side="left"
        label="Block"
        open={open}
        onOpenChange={setOpen}
        onSelect={act}
        trigger={<IconButton icon={GripVerticalIcon} label="Move or change this block" size="sm" />}
        items={[
          ...(on?.text
            ? [
                {
                  id: "turn",
                  label: "Turn into",
                  icon: PencilEdit02Icon,
                  items: KINDS.map(([label]) => ({ id: label, label })),
                },
                { id: "comment", label: "Comment", icon: Comment01Icon },
              ]
            : []),
          { id: "copy", label: "Duplicate", icon: Copy01Icon },
          { separator: true as const },
          { id: "delete", label: "Delete", icon: Delete02Icon, danger: true },
        ]}
      />
    </DragHandle>
  );
}
