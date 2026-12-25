// Writing on a record: a note for the team, an email that leaves now, a call or a meeting.
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Pills } from "@stackforge/ui/trame-marks";
import { useEffect, useRef, useState } from "react";

import type { Entry, RecordData, Target } from "./api.ts";
import { useCrm } from "./store.tsx";

type Mode = "note" | "out" | "call" | "meeting";
const HINT: Record<Mode, string> = {
  note: "Write a note for the team",
  out: "Write your email",
  call: "What was said?",
  meeting: "What was decided?",
};

export function Composer(props: {
  on: Target;
  data: RecordData;
  /** The email being answered. */
  reply: Entry | null;
  onDone: () => void;
}) {
  const { act, say, setup, email } = useCrm();
  const { data, reply, on } = props;
  const pool = data.person ? [data.person] : data.people;
  const [mode, setMode] = useState<Mode>("note");
  const [text, setText] = useState("");
  const [subject, setSubject] = useState("");
  const [to, setTo] = useState<readonly string[]>(
    data.person ? [data.person.id] : (data.deal?.personIds ?? pool.map((p) => p.id)).slice(0, 1),
  );
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!reply) return;
    const title = reply.title ?? "";
    setMode("out");
    setSubject(/^re:/i.test(title) ? title : `Re: ${title}`);
    // Someone the CRM does not know: whoever writes chooses, no one else gets it by mistake.
    setTo(reply.personIds.slice(0, 1));
    box.current?.focus();
  }, [reply]);

  const chosen = pool.filter((p) => to.includes(p.id));
  const names = chosen.map((p) => p.name).join(", ");
  const mail = mode === "out";
  const unreachable = mail ? chosen.filter((p) => !p.email) : [];
  const elsewhere = setup.settings.replyTo ?? (setup.receives ? null : email);
  const ready =
    text.trim() !== "" &&
    !busy &&
    (!mail || (chosen.length > 0 && unreachable.length === 0 && subject.trim() !== ""));
  const send = async () => {
    if (!ready) return;
    setBusy(true);
    const entry = await act("records.write", {
      on,
      kind: mode,
      text: text.trim(),
      personIds: mode === "note" ? [] : chosen.map((p) => p.id),
      ...(mail ? { subject: subject.trim() } : {}),
      ...(mail && reply ? { answers: reply.id } : {}),
      ...(mail && email ? { replyTo: email } : {}),
    });
    setBusy(false);
    if (!entry) return;
    setText("");
    setSubject("");
    say(mail ? `Email sent to ${names}` : mode === "note" ? "Note saved" : "Saved");
    props.onDone();
  };
  const hint = !mail
    ? ""
    : unreachable.length
      ? `${unreachable[0]!.name} has no email address`
      : elsewhere
        ? `Answers go to ${elsewhere}`
        : setup.receives
          ? "Answers come back here"
          : "Nobody would receive the answers: set an address in Settings, Email";
  return (
    <div className="fg-composer c-composer">
      <div className="c-comp-top">
        <Pills
          label="Write"
          value={mode}
          onChange={setMode}
          options={[
            { value: "note", label: "Note" },
            { value: "out", label: "Email" },
            { value: "call", label: "Call" },
            { value: "meeting", label: "Meeting" },
          ]}
        />
      </div>
      {mode === "note" ? null : (
        <div className="c-comp-to">
          {pool.length ? (
            <ActionMenu
              label="People"
              align="start"
              items={pool.map((p) => ({
                id: p.id,
                label: p.name,
                glyph: <Avatar name={p.name} size={16} />,
                checked: to.includes(p.id),
              }))}
              onSelect={(id) =>
                setTo(to.includes(id) ? to.filter((other) => other !== id) : [...to, id])
              }
              trigger={
                <button type="button" className="fg-pbtn">
                  <span className="fg-faint">{mail ? "To" : "With"}</span>
                  <span className="c-cut">{names || "Choose someone"}</span>
                </button>
              }
            />
          ) : (
            <span className="fg-faint">Add someone to {data.company.name} first</span>
          )}
          {mail ? (
            <input
              aria-label="Subject"
              placeholder="Subject"
              maxLength={200}
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
            />
          ) : null}
        </div>
      )}
      <textarea
        ref={box}
        aria-label="Text"
        rows={mail ? 4 : 2}
        value={text}
        placeholder={HINT[mode]}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send();
        }}
      />
      <div className="fg-composer-bar">
        <span className="fg-faint c-hint">{hint}</span>
        <Button
          size="sm"
          variant={ready ? "primary" : "secondary"}
          disabled={!ready}
          onClick={() => void send()}
        >
          {mail ? "Send" : "Save"}
        </Button>
      </div>
    </div>
  );
}
