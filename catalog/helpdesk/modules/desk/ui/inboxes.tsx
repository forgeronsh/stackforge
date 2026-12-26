import { Button } from "@stackforge/ui/button";
import { CopyBlock } from "@stackforge/ui/copy-block";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input, Textarea } from "@stackforge/ui/form";
import { navigate, useAction, useLocation, useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { useDesk, type Desk } from "../../../shared/ui/desk.tsx";
import type { inboxAddress } from "../queries/inbox-address.query.ts";
import type { saveInbox } from "../actions/save-inbox.action.ts";
import { Setting } from "./rows.tsx";

type Inbox = Omit<Desk["inboxes"][number], "place">;

export interface SectionProps {
  /** The button of the title bar opened a new one. */
  adding: boolean;
  onAdded: () => void;
}

export function Inboxes({ adding, onAdded }: SectionProps) {
  const desk = useDesk();
  const { search } = useLocation();
  const [picked, setEditing] = useState<Inbox | null>(null);
  // `?edit=` opens one: the first screen leads here with the inbox it just added.
  const editing = picked ?? desk.inboxes.find((x) => x.id === search.get("edit")) ?? null;
  const close = () => {
    setEditing(null);
    if (search.has("edit")) navigate("/settings/inboxes", { replace: true });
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
      {adding || editing ? (
        // A new inbox stays open once added: what is left to do is to send its mails here.
        <InboxDialog key={editing?.id} inbox={editing} onAdded={setEditing} onClose={close} />
      ) : null}
    </div>
  );
}

/** Where the mail server of the team sends what customers write to the inbox. */
function Forwarding({ inbox }: { inbox: Inbox }) {
  const { data } = useQuery<typeof inboxAddress>("desk.inboxAddress", { id: inbox.id });
  if (!data) return null;
  if (data.address === null)
    return (
      <p className="fg-muted">
        This server receives no mail yet: read {inbox.address} yourself, and add the answers to
        their tickets.
      </p>
    );
  return (
    <div className="hd-forward">
      <CopyBlock label="Forward its mails to" value={data.address} />
      <small className="fg-muted">
        Set it once at your mail provider. Each new mail then opens a ticket here.
      </small>
    </div>
  );
}

function InboxDialog(props: {
  inbox: Inbox | null;
  onAdded: (inbox: Inbox) => void;
  onClose: () => void;
}) {
  const { inbox, onClose } = props;
  const desk = useDesk();
  const { run, pending } = useAction<typeof saveInbox>("desk.saveInbox");
  const [name, setName] = useState(inbox?.name ?? "");
  const [address, setAddress] = useState(inbox?.address ?? "");
  const [signature, setSignature] = useState(inbox?.signature ?? "");
  const ready = name.trim() !== "" && address.includes("@") && !pending;
  const save = async () => {
    const values = { ...(inbox ? { id: inbox.id } : {}), name, address, signature };
    const saved = await desk.attempt(() => run(values), inbox ? "Inbox saved" : `${name} added`);
    if (!saved) return;
    if (inbox) onClose();
    else props.onAdded(saved);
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
        <Field label="Email address" hint="The one your customers write to">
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
        {inbox ? <Forwarding inbox={inbox} /> : null}
      </div>
    </Dialog>
  );
}
