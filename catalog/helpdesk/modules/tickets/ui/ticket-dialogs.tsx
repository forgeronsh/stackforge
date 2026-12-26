import { Button } from "@stackforge/ui/button";
import { Combobox } from "@stackforge/ui/combobox";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input, Textarea } from "@stackforge/ui/form";
import { useAction } from "@stackforge/sdk/pages";
import { useState } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import { useRead } from "../../../shared/ui/read.ts";
import type { createIssue } from "../actions/create-issue.action.ts";
import type { mergeTickets } from "../actions/merge-tickets.action.ts";
import type { receiveMessage } from "../actions/receive-message.action.ts";
import type { searchTickets } from "../queries/search-tickets.query.ts";
import type { InboxModel, Opened } from "./use-inbox.ts";

/** What the customer said outside the app: on the phone, in a mail that reached someone else. */
export function AddAnswer({ number, onClose }: { number: number; onClose: () => void }) {
  const desk = useDesk();
  const { run, pending } = useAction<typeof receiveMessage>("tickets.receive");
  const [text, setText] = useState("");
  const ready = text.trim() !== "" && !pending;
  const add = async () => {
    if (ready && (await desk.act(() => run({ ticket: number, text }), "Their answer is added")))
      onClose();
  };
  return (
    <Dialog
      title="Add the customer's answer"
      description="They called, or wrote somewhere else: the time to reply starts again."
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={!ready} onClick={() => void add()}>
          Add
        </Button>
      }
    >
      <Field label="What they said">
        {(c) => (
          <Textarea
            {...c}
            data-autofocus=""
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        )}
      </Field>
    </Dialog>
  );
}

interface MergeProps {
  m: InboxModel;
  number: number;
  onClose: () => void;
}

/** Two tickets for one question: this one's messages join the other, and this one closes. */
export function MergeTicket({ m, number, onClose }: MergeProps) {
  const { run } = useAction<typeof mergeTickets>("tickets.merge");
  const [text, setText] = useState("");
  const [into, setInto] = useState<string | null>(null);
  const { data = [], loading } = useRead<typeof searchTickets>("tickets.search", {
    text: text || String(m.line?.company ?? m.line?.from ?? ""),
    limit: 12,
  });
  const options = data
    .filter((t) => t.number !== number)
    .map((t) => ({
      value: String(t.number),
      label: t.subject,
      hint: `#${t.number} ${t.company ?? t.from}`,
    }));
  const merge = () => {
    if (into === null) return;
    onClose();
    m.leave([number], () => run({ ticket: number, into: Number(into) }), `Merged into #${into}`);
  };
  return (
    <Dialog
      title={`Merge #${number} into another ticket`}
      description="Its messages join the other ticket, and this one closes."
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={into === null} onClick={merge}>
          Merge
        </Button>
      }
    >
      <Combobox
        data-autofocus=""
        label="The other ticket"
        placeholder="Find a ticket by its subject, customer or number"
        value={into}
        onChange={setInto}
        onInputChange={setText}
        filter={false}
        loading={loading}
        options={options}
        emptyText="No other ticket like this"
      />
    </Dialog>
  );
}

interface IssueProps {
  ticket: Opened["ticket"];
  onClose: () => void;
}

/** The last team used, for the next issue. */
let lastTeam = "";

export function CreateIssue({ ticket, onClose }: IssueProps) {
  const desk = useDesk();
  const { run, pending } = useAction<typeof createIssue>("tickets.createIssue");
  const [team, setTeam] = useState(lastTeam);
  const [title, setTitle] = useState(ticket.subject);
  const ready = team.trim() !== "" && title.trim() !== "" && !pending;
  const create = async () => {
    if (!ready) return;
    const done = await desk.act(
      () => run({ ticket: ticket.number, team: team.trim().toUpperCase(), title }),
      "The issue is in Tasks",
    );
    if (!done) return;
    lastTeam = team;
    onClose();
  };
  return (
    <Dialog
      title="Create an issue in Tasks"
      description="It holds the customer's last message and links back to this ticket."
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={!ready} onClick={() => void create()}>
          Create
        </Button>
      }
    >
      <div className="hd-form">
        <Field label="Title">
          {(c) => <Input {...c} value={title} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        <Field label="Team" hint="Its key, the letters before the number of its issues: OPS">
          {(c) => (
            <Input
              {...c}
              data-autofocus=""
              maxLength={10}
              value={team}
              onChange={(e) => setTeam(e.target.value.toUpperCase())}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
