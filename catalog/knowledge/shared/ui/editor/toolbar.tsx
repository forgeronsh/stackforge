// The bar over a selection, and the keys above a phone's keyboard.
import {
  Add01Icon,
  AtSignIcon,
  BoldIcon,
  CheckListIcon,
  CodeIcon,
  Comment01Icon,
  Heading01Icon,
  Image01Icon,
  ItalicIcon,
  LeftToRightListBulletIcon,
  Link01Icon,
  StrikethroughIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { Kbd } from "@stackforge/ui/marks";
import { SelectMenu } from "@stackforge/ui/overlays";
import { Toolbar } from "@stackforge/ui/toolbar";
import { useEditorState, type Editor } from "@tiptap/react";
import { useState } from "react";

import { safeLink } from "../../doc/doc.ts";
import { KINDS, kindOf, turnInto } from "./blocks.ts";

function Key(props: { icon: IconDefinition; label: string; on?: boolean; run: () => void }) {
  return (
    <IconButton
      icon={props.icon}
      label={props.label}
      size="sm"
      aria-pressed={props.on ?? false}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.run}
    />
  );
}

const marksOf = ({ editor }: { editor: Editor }) => ({
  bold: editor.isActive("bold"),
  italic: editor.isActive("italic"),
  strike: editor.isActive("strike"),
  code: editor.isActive("code"),
  link: editor.isActive("link"),
  focused: editor.isFocused,
  kind: kindOf(editor),
});

export function FormatBar(props: { editor: Editor; onLink: () => void; onComment?: () => void }) {
  const { editor, onLink, onComment } = props;
  const now = useEditorState({ editor, selector: marksOf });
  const chain = () => editor.chain().focus();
  return (
    <Toolbar className="k-bubble" label="Format">
      <SelectMenu
        label="Kind of block"
        variant="chip"
        className="k-kind"
        value={now.kind}
        onChange={(kind) => kind && turnInto(editor, kind)}
        options={KINDS.map(([label]) => ({ value: label, label }))}
      />
      <Key icon={BoldIcon} label="Bold" on={now.bold} run={() => chain().toggleBold().run()} />
      <Key
        icon={ItalicIcon}
        label="Italic"
        on={now.italic}
        run={() => chain().toggleItalic().run()}
      />
      <Key
        icon={StrikethroughIcon}
        label="Strike"
        on={now.strike}
        run={() => chain().toggleStrike().run()}
      />
      <Key icon={CodeIcon} label="Code" on={now.code} run={() => chain().toggleCode().run()} />
      <Key
        icon={Link01Icon}
        label="Link"
        on={now.link}
        run={() => (now.link ? chain().unsetLink().run() : onLink())}
      />
      {onComment ? (
        <Button
          size="sm"
          variant="ghost"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onComment}
        >
          <Icon icon={Comment01Icon} size={12} variant="mono" />
          Comment
        </Button>
      ) : null}
    </Toolbar>
  );
}

export function LinkBox({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const [value, setValue] = useState("");
  const [bad, setBad] = useState(false);
  const set = () => {
    const typed = value.trim();
    const href = safeLink(typed) ? typed : `https://${typed}`;
    if (typed === "" || !URL.canParse(href, window.location.origin)) return setBad(true);
    editor.chain().focus().setLink({ href }).run();
    onDone();
  };
  return (
    <form
      className="k-bubble k-link"
      onSubmit={(event) => {
        event.preventDefault();
        set();
      }}
    >
      <Icon icon={Link01Icon} size={12} variant="mono" />
      <input
        autoFocus
        value={value}
        placeholder="Paste a link"
        aria-label="Link"
        aria-invalid={bad}
        onChange={(event) => {
          setValue(event.target.value);
          setBad(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          editor.commands.focus();
          onDone();
        }}
      />
      <Kbd>↵</Kbd>
    </form>
  );
}

export function PhoneKeys({ editor }: { editor: Editor }) {
  const now = useEditorState({ editor, selector: marksOf });
  if (!now.focused) return null;
  const chain = () => editor.chain().focus();
  return (
    <div className="k-keys" role="toolbar" aria-label="Format">
      <Key icon={Add01Icon} label="Add a block" run={() => chain().insertContent("/").run()} />
      <Key icon={AtSignIcon} label="Mention" run={() => chain().insertContent("@").run()} />
      <Key
        icon={CheckListIcon}
        label="Checklist"
        on={now.kind === "Checklist"}
        run={() => chain().toggleTaskList().run()}
      />
      <Key
        icon={LeftToRightListBulletIcon}
        label="List"
        on={now.kind === "List"}
        run={() => chain().toggleBulletList().run()}
      />
      <Key
        icon={Heading01Icon}
        label="Title"
        on={now.kind === "Title"}
        run={() => chain().toggleHeading({ level: 2 }).run()}
      />
      <Key icon={BoldIcon} label="Bold" on={now.bold} run={() => chain().toggleBold().run()} />
      <Key
        icon={Image01Icon}
        label="Picture or file"
        run={() => chain().insertContent({ type: "file" }).run()}
      />
      <Button size="sm" variant="ghost" onClick={() => editor.commands.blur()}>
        Done
      </Button>
    </div>
  );
}
