// The conversation: what the customer reads, what stays in the team (amber), what was asked to
// someone outside the ticket (folded), and the facts between them (one quiet line each).
import { ArrowRight01Icon, ClipIcon, LockIcon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { query, useAction } from "@stackforge/sdk/pages";
import { useContext, useEffect, useRef, useState } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import { PeopleContext, Who } from "../../../shared/ui/people.tsx";
import { moment, stamp } from "../../../shared/ui/time.ts";
import type { cancelMessage } from "../actions/cancel-message.action.ts";
import type { fileUrl } from "../queries/file-url.query.ts";
import { grouped } from "./grouped.ts";
import type { Opened } from "./use-inbox.ts";

type Msg = Opened["messages"][number];

interface ThreadProps {
  opened: Opened;
  now: Date;
  /** A mail called back: its text goes back to the box. */
  onCalledBack: (text: string) => void;
}

export function Thread({ opened, now, onCalledBack }: ThreadProps) {
  const end = useRef<HTMLDivElement>(null);
  const { messages } = opened;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);
  const message = (m: Msg) => (
    <Message key={m.id} m={m} opened={opened} now={now} onCalledBack={onCalledBack} />
  );
  return (
    <div className="hd-thread">
      <div className="hd-thread-in">
        {grouped(messages).map((item) =>
          Array.isArray(item) ? (
            <SideChat key={item[0]?.side?.id} messages={item}>
              {item.map(message)}
            </SideChat>
          ) : (
            message(item)
          ),
        )}
        <div ref={end} />
      </div>
    </div>
  );
}

/** Messages with someone outside the ticket, folded: the customer never sees them. */
function SideChat(props: { messages: Msg[]; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const n = props.messages.length;
  return (
    <div className="hd-side" data-open={open || undefined}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon icon={ArrowRight01Icon} size={12} variant="mono" />
        Side chat with {props.messages[0]?.side?.name}
        <span className="fg-faint">{n === 1 ? "1 message" : `${n} messages`}</span>
      </button>
      {open ? props.children : null}
    </div>
  );
}

function Message({ m, opened, now, onCalledBack }: { m: Msg } & ThreadProps) {
  const people = useContext(PeopleContext);
  const { inboxes } = useDesk();
  const when = stamp(new Date(m.at), now);
  if (m.kind === "event")
    return (
      <p className="hd-event">
        {m.text}
        <time dateTime={m.at}>{when}</time>
      </p>
    );
  // Without an author: the customer, the person of the side chat, or a rule in the inbox's name.
  const desk = inboxes.find((x) => x.id === opened.ticket.inboxId)?.name ?? "Helpdesk";
  const outside = m.kind === "in" ? opened.contact.name : m.kind === "side" ? m.side?.name : desk;
  const name = m.authorId ? people.name(m.authorId) : (outside ?? desk);
  return (
    <article className="hd-msg" data-kind={m.kind}>
      {m.authorId ? <Who id={m.authorId} size={22} /> : <Avatar name={name} size={22} />}
      <div>
        <header>
          <b>{name}</b>
          {m.kind === "note" ? (
            <span className="fg-support-vis">
              <Icon icon={LockIcon} size={10} variant="mono" />
              Only your team
            </span>
          ) : null}
          <time dateTime={m.at}>{when}</time>
        </header>
        <p>
          <Linked text={m.text} />
        </p>
        {m.files.length ? <Files m={m} /> : null}
        <Leaving m={m} now={now} onCalledBack={onCalledBack} />
      </div>
    </article>
  );
}

/** The text of a message, its addresses as links. */
const Linked = ({ text }: { text: string }) =>
  text.split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)])/).map((part, i) =>
    i % 2 === 1 ? (
      <a key={i} href={part} target="_blank" rel="noreferrer noopener">
        {part}
      </a>
    ) : (
      part
    ),
  );

function Files({ m }: { m: Msg }) {
  const desk = useDesk();
  const open = async (key: string) => {
    const file = await desk.attempt(() =>
      query<typeof fileUrl>("tickets.file", { messageId: m.id, key }),
    );
    if (file) window.open(file.url, "_blank", "noopener");
  };
  return (
    <span className="hd-files">
      {m.files.map((f) => (
        <Badge key={f.key} asChild variant="outline" icon={ClipIcon}>
          <button type="button" onClick={() => void open(f.key)}>
            {f.name}
          </button>
        </Badge>
      ))}
    </span>
  );
}

const SOON = 60_000;

/** A mail that waits for its hour can be called back; one that is late says so. */
function Leaving({ m, now, onCalledBack }: { m: Msg } & Omit<ThreadProps, "opened">) {
  const desk = useDesk();
  const { run, pending } = useAction<typeof cancelMessage>("tickets.cancelMessage");
  if (m.sendAt === null || m.sentAt !== null) return null;
  const at = new Date(m.sendAt);
  const wait = at.getTime() - now.getTime();
  if (wait < SOON && wait > -2 * SOON) return null;
  const callBack = async () => {
    const back = await desk.attempt(() => run({ messageId: m.id }), "Called back");
    if (back) onCalledBack(back.text);
  };
  return (
    <span className="hd-files hd-leaving">
      <span data-late={wait < 0 || undefined}>
        {wait < 0 ? "Not sent yet, it is tried again" : `Goes ${moment(at, now)}`}
      </span>
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => void callBack()}>
        Call it back
      </Button>
    </span>
  );
}
