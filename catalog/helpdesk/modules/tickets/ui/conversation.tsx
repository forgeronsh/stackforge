// The ticket on screen: its thread, and the box that answers it.
import { Link, useAction } from "@stackforge/sdk/pages";
import { useContext, useRef, useState } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import { PeopleContext } from "../../../shared/ui/people.tsx";
import { tomorrowMorning } from "../../../shared/ui/time.ts";
import type { noteTicket } from "../actions/note-ticket.action.ts";
import type { replyTicket } from "../actions/reply-ticket.action.ts";
import type { sideChat } from "../actions/side-chat.action.ts";
import { Composer, type SendOptions } from "./composer.tsx";
import { draftOf, EMPTY, keepDraft, mentioned, type Draft } from "./drafts.ts";
import { sidesOf } from "./side-to.tsx";
import { Thread } from "./thread.tsx";
import type { InboxModel, Opened } from "./use-inbox.ts";

/** The side chat as the action takes it. */
function sideTo(to: string) {
  if (to.startsWith("side:")) return { sideId: to.slice(5) };
  if (to.startsWith("person:")) return { to: { personId: to.slice(7) } };
  return { to: { email: to } };
}

export function Conversation({ m, opened }: { m: InboxModel; opened: Opened }) {
  const desk = useDesk();
  const people = useContext(PeopleContext);
  const { number, subject } = opened.ticket;
  const replying = useAction<typeof replyTicket>("tickets.reply");
  const noting = useAction<typeof noteTicket>("tickets.note");
  const asking = useAction<typeof sideChat>("tickets.sideChat");
  const [draft, show] = useState(() => draftOf(number));
  const box = useRef<HTMLTextAreaElement>(null);

  const setDraft = (change: (draft: Draft) => Draft) =>
    show((d) => {
      const next = change(d);
      keepDraft(number, next);
      return next;
    });

  const send = ({ solve = false, tomorrow = false }: SendOptions) => {
    const { mode, text, files, savedReplyId, to } = draft;
    const message = { ticket: number, text: text.trim(), files };
    const restore = () => setDraft(() => draft);
    const customer = opened.contact.name.split(" ")[0] ?? "";
    setDraft(() => ({ ...EMPTY, mode }));

    if (mode === "reply") {
      const run = () =>
        replying.run({
          ...message,
          solve,
          ...(savedReplyId ? { savedReplyId } : {}),
          ...(tomorrow ? { sendAt: tomorrowMorning(new Date()) } : {}),
        });
      if (solve) {
        // The next ticket takes the screen: what was written stays with this one if it fails.
        keepDraft(number, EMPTY);
        m.leave([number], run, `Sent to ${customer}, #${number} solved`, () =>
          keepDraft(number, draft),
        );
        return;
      }
      // Answered, it leaves the open tickets: it stays on screen until the person moves on.
      if (!m.reading) m.open(number);
      const said = tomorrow ? "Goes tomorrow at 9:00" : `Sent to ${customer}`;
      void desk.act(run, said, restore).then((done) => done || restore());
      return;
    }
    if (mode === "note") {
      const mentionIds = mentioned(text, people.list);
      void desk
        .act(() => noting.run({ ...message, mentionIds }), "Note added", restore)
        .then((done) => done || restore());
      return;
    }
    if (to === null) return;
    const name =
      sidesOf(opened.messages).find((s) => to === `side:${s.id}`)?.name ??
      (to.startsWith("person:") ? people.name(to.slice(7)) : to);
    void desk
      .act(() => asking.run({ ...message, ...sideTo(to) }), `Sent to ${name}`, restore)
      .then((done) => done || restore());
  };

  return (
    <section className="hd-conv" aria-label={subject}>
      <Thread
        opened={opened}
        now={m.now}
        onCalledBack={(text) => {
          setDraft((d) => (d.text === "" ? { ...d, mode: "reply", text } : d));
          box.current?.focus();
        }}
      />
      <div className="hd-foot">
        {opened.mergedInto === null ? (
          <Composer opened={opened} draft={draft} setDraft={setDraft} onSend={send} box={box} />
        ) : (
          <p className="hd-merged">
            This ticket goes on in{" "}
            <Link to={`/all/${opened.mergedInto}`}>#{opened.mergedInto}</Link>
          </p>
        )}
      </div>
    </section>
  );
}
