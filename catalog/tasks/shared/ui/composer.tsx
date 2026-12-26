// Where a comment is written. "@" offers the people of the Organization; Cmd Enter sends.
import { Button } from "@stackforge/ui/button";
import { useContext, useRef, useState } from "react";

import { withMentions } from "./activity.ts";
import { PeopleContext, Who } from "./people.tsx";

/** The name being typed after an "@", when the caret is at the end of one. */
const CALL = /(?:^|\s)@([\p{L}\p{N}' -]{0,40})$/u;

export function Composer(props: {
  onTyping: (typing: boolean) => void;
  /** Resolves to false when the comment was not taken: it comes back in the field. */
  onSend: (body: string) => Promise<boolean>;
}) {
  const people = useContext(PeopleContext);
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [at, setAt] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);

  const write = (next: string, position: number) => {
    setText(next);
    setCaret(position);
    setAt(0);
    props.onTyping(next.trim() !== "");
  };
  const called = CALL.exec(text.slice(0, caret))?.[1];
  const wanted = called?.toLowerCase();
  const offered =
    wanted === undefined
      ? []
      : people.list
          .filter((p) => p.name.toLowerCase().startsWith(wanted) && p.name.toLowerCase() !== wanted)
          .slice(0, 6);

  const call = (name: string) => {
    const start = caret - (called?.length ?? 0);
    const next = `${text.slice(0, start)}${name} ${text.slice(caret)}`;
    const position = start + name.length + 1;
    write(next, position);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(position, position);
    });
  };
  const send = async () => {
    const body = text.trim();
    if (!body) return;
    write("", 0);
    if (!(await props.onSend(withMentions(body, people.list)))) write(text, text.length);
  };

  return (
    <div className="tk-composer">
      {offered.length > 0 ? (
        <div className="tk-call" role="listbox" aria-label="People">
          {offered.map((p, index) => (
            <button
              key={p.id}
              type="button"
              role="option"
              aria-selected={index === at}
              // Before the field loses the focus.
              onMouseDown={(event) => {
                event.preventDefault();
                call(p.name);
              }}
            >
              <Who id={p.id} size={16} />
              {p.name}
            </button>
          ))}
        </div>
      ) : null}
      <div className="fg-composer">
        <textarea
          ref={field}
          rows={1}
          aria-label="Comment"
          placeholder="Comment, @ to call someone"
          value={text}
          onChange={(event) => write(event.target.value, event.target.selectionStart)}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            if (offered.length > 0) {
              const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
              if (step !== 0) {
                event.preventDefault();
                setAt((at + step + offered.length) % offered.length);
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                call(offered[at]!.name);
                return;
              }
            }
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send();
            if (event.key === "Escape") {
              event.stopPropagation();
              event.currentTarget.blur();
            }
          }}
        />
        <div className="fg-composer-bar">
          <Button
            size="sm"
            variant={text.trim() ? "primary" : "secondary"}
            disabled={!text.trim()}
            onClick={() => void send()}
          >
            Comment
          </Button>
        </div>
      </div>
    </div>
  );
}
