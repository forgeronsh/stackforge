import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input, Textarea } from "@stackforge/ui/form";
import { useAction } from "@stackforge/sdk/pages";
import { useState } from "react";

import { useDesk, type Desk } from "../../../shared/ui/desk.tsx";
import type { saveInbox } from "../actions/save-inbox.action.ts";
import { Setting } from "./rows.tsx";

type Inbox = Desk["inboxes"][number];

export interface SectionProps {
  /** The button of the title bar opened a new one. */
  adding: boolean;
  onAdded: () => void;
}

export function Inboxes({ adding, onAdded }: SectionProps) {
  const desk = useDesk();
  const [editing, setEditing] = useState<Inbox | null>(null);
  const close = () => {
    setEditing(null);
    onAdded();
  };
  return (
    <div>
      {desk.inboxes.map((x) => (
        <Setting key={x.id} label={x.name} help={x.address}>
          {desk.admin ? (
            <Button size="sm" aria-label={`Edit ${x.name}`} onClick={() => setEditing(x)}>
              Edit
            </Button>
          ) : null}
        </Setting>
      ))}
      {desk.ready && desk.inboxes.length === 0 ? <p className="fg-muted">No inbox yet.</p> : null}
      {adding || editing ? <InboxDialog inbox={editing} onClose={close} /> : null}
    </div>
  );
}

function InboxDialog({ inbox, onClose }: { inbox: Inbox | null; onClose: () => void }) {
  const desk = useDesk();
  const { run, pending } = useAction<typeof saveInbox>("desk.saveInbox");
  const [name, setName] = useState(inbox?.name ?? "");
  const [address, setAddress] = useState(inbox?.address ?? "");
  const [signature, setSignature] = useState(inbox?.signature ?? "");
  const ready = name.trim() !== "" && address.includes("@") && !pending;
  const save = async () => {
    const values = { ...(inbox ? { id: inbox.id } : {}), name, address, signature };
    if (await desk.attempt(() => run(values), inbox ? "Inbox saved" : `${name} is ready`))
      onClose();
  };
  return (
    <Dialog
      title={inbox ? "Edit the inbox" : "New inbox"}
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={!ready} onClick={() => void save()}>
          {inbox ? "Save" : "Add"}
        </Button>
      }
    >
      <div className="hd-form">
        <Field label="Name">
          {(c) => (
            <Input
              {...c}
              data-autofocus=""
              placeholder="Support"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label="Email address" hint="Answers go out with it">
          {(c) => (
            <Input
              {...c}
              type="email"
              placeholder="support@your-company.com"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          )}
        </Field>
        <Field label="Signature" hint="Added under each reply">
          {(c) => (
            <Textarea
              {...c}
              rows={3}
              value={signature}
              onChange={(e) => setSignature(e.target.value)}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
