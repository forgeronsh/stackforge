// Who a side chat is with: one already open on the ticket, someone of the team, or an address.
import { Avatar } from "@stackforge/ui/avatar";
import { Combobox } from "@stackforge/ui/combobox";
import { useContext, useEffect, useMemo, useState } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import { PeopleContext, Who } from "../../../shared/ui/people.tsx";
import type { Opened } from "./use-inbox.ts";

interface SideToProps {
  opened: Opened;
  value: string | null;
  onChange: (to: string | null) => void;
}

/** The side chats of a ticket, the last one used first. */
export const sidesOf = (messages: Opened["messages"]) =>
  [
    ...new Map(messages.flatMap((m) => (m.side ? [[m.side.id, m.side] as const] : []))).values(),
  ].toReversed();

const isEmail = (text: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text.trim());

export function SideTo({ opened, value, onChange }: SideToProps) {
  const { me } = useDesk();
  const people = useContext(PeopleContext);
  const [typed, setTyped] = useState("");
  const sides = useMemo(() => sidesOf(opened.messages), [opened.messages]);
  const last = sides[0]?.id;
  // Most often the person goes on with the chat they started.
  useEffect(() => {
    if (value === null && last !== undefined) onChange(`side:${last}`);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [last]);

  const options = [
    ...sides.map((s) => ({
      value: `side:${s.id}`,
      label: s.name,
      hint: "go on",
      glyph: <Avatar name={s.name} size={16} />,
    })),
    ...people.list
      .filter((p) => p.id !== me && !sides.some((s) => s.personId === p.id))
      .map((p) => ({ value: `person:${p.id}`, label: p.name, glyph: <Who id={p.id} /> })),
  ];
  const isAddress = value !== null && !options.some((o) => o.value === value);
  return (
    <div className="hd-to">
      <span className="fg-faint">To</span>
      <Combobox
        label="Side chat with"
        placeholder="A colleague, or an email address"
        value={value}
        onChange={onChange}
        onInputChange={setTyped}
        options={isAddress ? [...options, { value, label: value }] : options}
        emptyText="Type an email address to write to someone outside"
        {...(isEmail(typed)
          ? {
              onCreate: (label: string) => ({ value: label.trim(), label: label.trim() }),
              createLabel: (query: string) => `Write to ${query}`,
            }
          : {})}
      />
    </div>
  );
}
