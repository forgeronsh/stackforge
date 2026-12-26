import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input, Textarea } from "@stackforge/ui/form";
import { useAction, type ResultOf } from "@stackforge/sdk/pages";
import { useState } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import { Nothing, Waiting } from "../../../shared/ui/parts.tsx";
import { useRead } from "../../../shared/ui/read.ts";
import type { deleteReply } from "../actions/delete-reply.action.ts";
import type { saveReply } from "../actions/save-reply.action.ts";
import type { listReplies } from "../queries/list-replies.query.ts";
import type { SectionProps } from "./inboxes.tsx";

type Reply = ResultOf<typeof listReplies>[number];

export function Replies({ adding, onAdded }: SectionProps) {
  const { data: replies, error } = useRead<typeof listReplies>("desk.replies", {});
  const [editing, setEditing] = useState<Reply | null>(null);
  if (!replies) return <Waiting error={error} />;
  const close = () => {
    setEditing(null);
    onAdded();
  };
  return (
    <div>
      {replies.map((r) => (
        <button key={r.id} type="button" className="hd-saved" onClick={() => setEditing(r)}>
          <span className="hd-cut">{r.name}</span>
          {r.folder ? <span className="fg-faint">{r.folder}</span> : null}
          <span className="fg-faint">
            {r.uses === 0 ? "Not used yet" : r.uses === 1 ? "Used once" : `Used ${r.uses} times`}
          </span>
        </button>
      ))}
      {replies.length === 0 ? (
        <Nothing
          scene="tray"
          title="No saved reply yet"
          text="Write once what you answer often, then type / in a reply to use it."
        />
      ) : null}
      {adding || editing ? <ReplyDialog reply={editing} onClose={close} /> : null}
    </div>
  );
}

function ReplyDialog({ reply, onClose }: { reply: Reply | null; onClose: () => void }) {
  const desk = useDesk();
  const { run, pending } = useAction<typeof saveReply>("desk.saveReply");
  const { run: remove } = useAction<typeof deleteReply>("desk.deleteReply");
  const [name, setName] = useState(reply?.name ?? "");
  const [folder, setFolder] = useState(reply?.folder ?? "");
  const [text, setText] = useState(reply?.text ?? "");
  const ready = name.trim() !== "" && text.trim() !== "" && !pending;
  const save = async () => {
    const values = { ...(reply ? { id: reply.id } : {}), name, folder, text };
    if (await desk.attempt(() => run(values), "Reply saved")) onClose();
  };
  const drop = async (id: string) => {
    const done = await desk.attempt(
      async () => {
        await remove({ id });
        return true;
      },
      "Reply deleted",
      () => remove({ id, restore: true }),
    );
    if (done) onClose();
  };
  return (
    <Dialog
      title={reply ? "Edit the reply" : "New saved reply"}
      onClose={onClose}
      footer={
        <>
          {reply ? (
            <Button variant="ghost" onClick={() => void drop(reply.id)}>
              Delete
            </Button>
          ) : null}
          <Button variant="primary" disabled={!ready} onClick={() => void save()}>
            {reply ? "Save" : "Add"}
          </Button>
        </>
      }
    >
      <div className="hd-form">
        <div className="hd-pair">
          <Field label="Name">
            {(c) => (
              <Input
                {...c}
                data-autofocus=""
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <Field label="Folder">
            {(c) => (
              <Input
                {...c}
                placeholder="General"
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
              />
            )}
          </Field>
        </div>
        <Field
          label="Text"
          hint="{{first_name}} is the customer, {{agent_first_name}} whoever answers, {{ticket}} the number"
        >
          {(c) => (
            <Textarea {...c} rows={8} value={text} onChange={(e) => setText(e.target.value)} />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
