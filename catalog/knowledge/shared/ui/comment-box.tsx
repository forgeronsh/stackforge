// Where a comment is written: @ names someone, Enter sends.
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Textarea } from "@stackforge/ui/form";
import { useRef, useState, type ReactNode } from "react";

import { peopleNamed } from "./editor/typed.tsx";
import type { PersonName } from "./names.tsx";

const NAMED = /\[@?([^\]]+)\]\(person:([\w-]+)\)/g;

/** A comment as it is read: the names it holds stand out. */
export function Said({ body }: { body: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const found of body.matchAll(NAMED)) {
    parts.push(body.slice(at, found.index));
    parts.push(
      <span key={found.index} className="k-person">
        @{found[1]}
      </span>,
    );
    at = found.index + found[0].length;
  }
  return (
    <>
      {parts}
      {body.slice(at)}
    </>
  );
}

/** `@Ada Martin` as it is typed, `[Ada Martin](person:p_ada)` as it is kept. */
export function withPeople(text: string, people: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [name, id] of [...people].sort(([a], [b]) => b.length - a.length))
    out = out.replaceAll(`@${name}`, `[${name}](person:${id})`);
  return out;
}

export interface CommentBoxProps {
  label: string;
  /** Sends the comment; the box empties when it says true. */
  onSend: (body: string) => Promise<boolean>;
  onCancel?: () => void;
  rows?: number;
  autoFocus?: boolean;
}

export function CommentBox({ label, onSend, onCancel, rows = 1, autoFocus }: CommentBoxProps) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<PersonName[]>([]);
  const [at, setAt] = useState(0);
  const [sending, setSending] = useState(false);
  const named = useRef(new Map<string, string>());
  const box = useRef<HTMLDivElement>(null);
  const area = () => box.current?.querySelector("textarea") ?? null;

  const typing = (value: string, cursor: number) =>
    /(?:^|\s)@([\p{L}\p{N}-]*)$/u.exec(value.slice(0, cursor));
  const change = (value: string, cursor: number) => {
    setText(value);
    const word = typing(value, cursor)?.[1];
    if (word === undefined) return setFound([]);
    void peopleNamed(word).then((people) => {
      const now = area();
      if (!now || typing(now.value, now.selectionStart)?.[1] !== word) return;
      setFound(people.slice(0, 5));
      setAt(0);
    });
  };
  const pick = (person: PersonName) => {
    const cursor = area()?.selectionStart ?? text.length;
    const start = text.slice(0, cursor).lastIndexOf("@");
    named.current.set(person.name, person.id);
    setText(`${text.slice(0, start)}@${person.name} ${text.slice(cursor)}`);
    setFound([]);
    area()?.focus();
  };
  const send = async () => {
    const body = withPeople(text.trim(), named.current);
    if (body === "" || sending) return;
    setSending(true);
    if (await onSend(body)) setText("");
    setSending(false);
  };

  return (
    <div className="k-reply" ref={box}>
      <Textarea
        rows={rows}
        autoFocus={autoFocus ?? false}
        value={text}
        aria-label={label}
        placeholder={label}
        onChange={(event) => change(event.target.value, event.target.selectionStart)}
        onBlur={() => setFound([])}
        onKeyDown={(event) => {
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (found.length > 0 && step !== 0) {
            event.preventDefault();
            setAt((at + step + found.length) % found.length);
          } else if (found.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
            event.preventDefault();
            pick(found[at]!);
          } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          } else if (event.key === "Escape") {
            if (found.length > 0) setFound([]);
            else onCancel?.();
          }
        }}
      />
      {found.length > 0 ? (
        <div className="k-who" role="listbox" aria-label="People">
          {found.map((person, n) => (
            <button
              key={person.id}
              type="button"
              role="option"
              aria-selected={n === at}
              className={n === at ? "fg-fmenu-i fg-on" : "fg-fmenu-i"}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(person);
              }}
            >
              <Avatar name={person.name} size={20} />
              <span className="k-cut">{person.name}</span>
            </button>
          ))}
        </div>
      ) : null}
      {onCancel || text ? (
        <span className="k-reply-b">
          {onCancel ? (
            <Button size="sm" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
          <Button size="sm" disabled={!text.trim() || sending} onClick={() => void send()}>
            Send
          </Button>
        </span>
      ) : null}
    </div>
  );
}
