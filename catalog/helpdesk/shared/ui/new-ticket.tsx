// A new ticket, both ways: we write to a customer, or we write down what they asked by phone.
import { Button } from "@stackforge/ui/button";
import { Combobox } from "@stackforge/ui/combobox";
import { Segmented } from "@stackforge/ui/controls";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input, Textarea } from "@stackforge/ui/form";
import { SelectMenu } from "@stackforge/ui/overlays";
import { navigate, useAction } from "@stackforge/sdk/pages";
import { useState } from "react";

import type { listContacts } from "../../modules/customers/index.ts";
import type { openTicket } from "../../modules/tickets/index.ts";
import { useDesk } from "./desk.tsx";
import { useRead } from "./read.ts";

const isEmail = (text: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text.trim());

type Way = "us" | "customer";

export function NewTicket({ onClose }: { onClose: () => void }) {
  const desk = useDesk();
  const { run, pending } = useAction<typeof openTicket>("tickets.open");
  const [way, setWay] = useState<Way>("us");
  const [typed, setTyped] = useState("");
  const [email, setEmail] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [company, setCompany] = useState("");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [inboxId, setInboxId] = useState<string | null>(null);
  const { data: contacts = [], loading } = useRead<typeof listContacts>("customers.contacts", {
    search: "",
  });
  const known = contacts.some((c) => c.email === email);
  const ready = email !== null && isEmail(email) && subject.trim() !== "" && text.trim() !== "";

  const options = contacts.map((c) => ({
    value: c.email,
    label: c.company ? `${c.name}, ${c.company}` : c.name,
    hint: c.email,
  }));
  if (email !== null && !known) options.push({ value: email, label: email, hint: "" });

  const create = async () => {
    if (!ready || pending) return;
    const inbox = inboxId ?? desk.inboxes[0]?.id;
    const ticket = await desk.attempt(() =>
      run({
        email: email.trim(),
        ...(!known && name.trim() ? { name } : {}),
        ...(!known && company.trim() ? { company } : {}),
        subject,
        text,
        from: way,
        channel: way === "us" ? "email" : "phone",
        ...(inbox ? { inboxId: inbox } : {}),
        ...(way === "customer" ? { assigneeId: desk.me } : {}),
      }),
    );
    if (!ticket) return;
    onClose();
    navigate(`/my/${ticket.number}`);
  };

  return (
    <Dialog
      title="New ticket"
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={!ready || pending} onClick={() => void create()}>
          {way === "us" ? "Send" : "Add the ticket"}
        </Button>
      }
    >
      <div className="hd-form">
        <Segmented
          label="Who starts"
          value={way}
          onChange={(v) => setWay(v as Way)}
          options={[
            { value: "us", label: "Write to a customer" },
            { value: "customer", label: "They called us" },
          ]}
        />
        <Field label={way === "us" ? "To" : "Who"}>
          {(c) => (
            <Combobox
              {...c}
              data-autofocus=""
              label="Customer"
              placeholder="A name, or an email address"
              value={email}
              onChange={setEmail}
              onInputChange={setTyped}
              loading={loading}
              options={options}
              emptyText="Nobody by this name. Type their email address."
              {...(isEmail(typed)
                ? {
                    onCreate: (label: string) => {
                      setEmail(label.trim());
                      return { value: label.trim(), label: label.trim() };
                    },
                    createLabel: (query: string) => `Add ${query}`,
                  }
                : {})}
            />
          )}
        </Field>
        {email !== null && !known ? (
          <div className="hd-pair">
            <Field label="Name">
              {(c) => <Input {...c} value={name} onChange={(e) => setName(e.target.value)} />}
            </Field>
            <Field label="Company">
              {(c) => <Input {...c} value={company} onChange={(e) => setCompany(e.target.value)} />}
            </Field>
          </div>
        ) : null}
        {desk.inboxes.length > 1 ? (
          <SelectMenu
            label="Inbox"
            showLabel
            value={inboxId ?? desk.inboxes[0]?.id ?? null}
            onChange={setInboxId}
            options={desk.inboxes.map((x) => ({ value: x.id, label: x.name }))}
          />
        ) : null}
        <Field label="Subject">
          {(c) => <Input {...c} value={subject} onChange={(e) => setSubject(e.target.value)} />}
        </Field>
        <Field label={way === "us" ? "Message" : "What they ask"}>
          {(c) => (
            <Textarea
              {...c}
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void create();
              }}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
