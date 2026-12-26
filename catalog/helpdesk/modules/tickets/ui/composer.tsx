// One box, three readers: the customer, the team (amber), or someone outside the ticket. "/" opens
// the saved replies, "@" calls a colleague into a note.
import { ArrowDown01Icon, CheckIcon, ClipIcon, ZapIcon } from "@forgeron/icons";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Segmented } from "@stackforge/ui/controls";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { useShortcuts } from "@stackforge/ui/hooks/use-shortcuts";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { fillReply } from "../../../shared/fill.ts";
import { useDesk } from "../../../shared/ui/desk.tsx";
import { PeopleContext, Who } from "../../../shared/ui/people.tsx";
import { useRead } from "../../../shared/ui/read.ts";
import { SEND_AND_SOLVE } from "../../../shared/ui/shortcuts.tsx";
import type { listReplies } from "../../desk/index.ts";
import { mention, mentionAt, type Draft, type Mode } from "./drafts.ts";
import { SideTo } from "./side-to.tsx";
import { Suggestions, useCursor, type Suggestion } from "./suggestions.tsx";
import { useFiles } from "./use-files.ts";
import type { Opened } from "./use-inbox.ts";

export interface SendOptions {
  solve?: boolean;
  tomorrow?: boolean;
}

interface ComposerProps {
  opened: Opened;
  draft: Draft;
  setDraft: (change: (draft: Draft) => Draft) => void;
  onSend: (options: SendOptions) => void;
  box: RefObject<HTMLTextAreaElement | null>;
}

const first = (name: string): string => name.split(" ")[0] ?? name;

export function Composer({ opened, draft, setDraft, onSend, box }: ComposerProps) {
  const { me } = useDesk();
  const people = useContext(PeopleContext);
  const { data: saved = [] } = useRead<typeof listReplies>("desk.replies", {});
  const [caret, setCaret] = useState(0);
  const { cursor, setCursor, onKey } = useCursor();
  const picker = useRef<HTMLInputElement>(null);
  const { mode, text, files } = draft;
  const customer = first(opened.contact.name);
  const change = (values: Partial<Draft>) => setDraft((d) => ({ ...d, ...values }));
  const attach = useFiles((file) => setDraft((d) => ({ ...d, files: [...d.files, file] })));

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text, box]);

  const focus = (next: Mode, start?: string) => {
    change({ mode: next, ...(start === undefined ? {} : { text: start }) });
    box.current?.focus();
  };
  useShortcuts({
    r: () => focus("reply"),
    n: () => focus("note"),
    "/": () => focus("reply", text || "/"),
  });

  const slash = mode === "reply" && /^\/[^\n]*$/.test(text) ? text.slice(1).toLowerCase() : null;
  const at = mode === "note" ? mentionAt(text, caret) : null;
  const items: Suggestion[] =
    slash !== null
      ? saved
          .filter((r) => `${r.name} ${r.folder}`.toLowerCase().includes(slash))
          .slice(0, 8)
          .map((r) => ({ id: r.id, label: r.name, hint: r.folder }))
      : at !== null
        ? people.list
            .filter((p) => p.name.toLowerCase().includes(at.toLowerCase()))
            .slice(0, 6)
            .map((p) => ({ id: p.id, label: p.name, mark: <Who id={p.id} size={20} /> }))
        : [];
  const listing = slash !== null || items.length > 0;

  const pick = (item: Suggestion) => {
    setCursor(0);
    if (slash === null) {
      const next = mention(text, caret, item.label);
      change({ text: next.text });
      setCaret(next.at);
      requestAnimationFrame(() => box.current?.setSelectionRange(next.at, next.at));
      return;
    }
    const reply = saved.find((r) => r.id === item.id);
    if (!reply) return;
    const agent = people.name(me);
    const filled = fillReply(reply.text, {
      customer: opened.contact.name,
      agent,
      ticket: opened.ticket.number,
    });
    change({ text: filled, savedReplyId: reply.id });
    box.current?.focus();
  };

  const ready =
    text.trim() !== "" &&
    slash === null &&
    attach.sending.length === 0 &&
    (mode !== "side" || draft.to !== null);
  const send = (options: SendOptions = {}) => {
    if (ready) onSend(options);
  };

  return (
    <div className="fg-composer hd-composer" data-mode={mode}>
      {listing ? (
        <Suggestions
          label={slash !== null ? "Saved replies" : "People"}
          items={items}
          empty={
            saved.length ? "No saved reply with this name" : "Write saved replies in the settings"
          }
          cursor={cursor}
          onCursor={setCursor}
          onPick={pick}
        />
      ) : null}
      {mode === "side" ? (
        <SideTo opened={opened} value={draft.to} onChange={(to) => change({ to })} />
      ) : null}
      <textarea
        ref={box}
        rows={2}
        aria-label={
          mode === "reply"
            ? `Reply to ${opened.contact.name}`
            : mode === "note"
              ? "Note for your team"
              : "Side chat"
        }
        placeholder={
          mode === "reply"
            ? `Reply to ${customer}, or type / for a saved reply`
            : mode === "note"
              ? "Only your team sees this. Type @ to call someone in"
              : `Ask someone outside the ticket. ${customer} does not see it`
        }
        value={text}
        onChange={(e) => {
          change({ text: e.target.value });
          setCaret(e.target.selectionStart);
          setCursor(0);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onPaste={(e) => {
          if (!e.clipboardData.files.length) return;
          e.preventDefault();
          attach.add(e.clipboardData.files);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            send({ solve: e.shiftKey && mode === "reply" });
          } else if (onKey(e, items, pick)) return;
          else if (e.key === "Escape") {
            if (slash !== null) change({ text: "" });
            else e.currentTarget.blur();
          }
        }}
      />
      {files.length || attach.sending.length ? (
        <span className="hd-files hd-given">
          {files.map((f) => (
            <Badge
              key={f.key}
              variant="outline"
              icon={ClipIcon}
              onRemove={() => change({ files: files.filter((x) => x.key !== f.key) })}
              removeLabel={`Remove ${f.name}`}
            >
              {f.name}
            </Badge>
          ))}
          {attach.sending.map((name) => (
            <Badge key={name} variant="outline" icon={ClipIcon} className="fg-faint">
              {name}, sending
            </Badge>
          ))}
        </span>
      ) : null}
      <div className="fg-composer-bar">
        <Segmented
          size="sm"
          label="Who reads this"
          value={mode}
          onChange={(v) => focus(v as Mode)}
          options={[
            { value: "reply", label: "Reply" },
            { value: "note", label: "Note" },
            { value: "side", label: "Side chat" },
          ]}
        />
        <IconButton
          icon={ZapIcon}
          label="Saved replies"
          size="sm"
          onClick={() => focus("reply", "/")}
          disabled={text !== "" && slash === null}
        />
        <IconButton
          icon={ClipIcon}
          label="Attach a file"
          size="sm"
          onClick={() => picker.current?.click()}
        />
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            attach.add([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <span className="hd-send">
          <Button size="sm" variant="primary" disabled={!ready} onClick={() => send()}>
            {mode === "note" ? "Add note" : "Send"}
          </Button>
          {mode === "reply" ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <IconButton
                    icon={ArrowDown01Icon}
                    label="Other ways to send"
                    size="sm"
                    disabled={!ready}
                  />
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => send({ solve: true })}>
                  <Icon icon={CheckIcon} size={12} variant="mono" />
                  Send and solve
                  <DropdownMenuShortcut>{SEND_AND_SOLVE}</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => send({ tomorrow: true })}>
                  Send tomorrow at 9:00
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </span>
      </div>
    </div>
  );
}
