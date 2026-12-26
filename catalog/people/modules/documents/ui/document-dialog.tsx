// Publish a document of the company, or change it: a text, a file, or both.
import { useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { FileInput } from "@stackforge/ui/file-input";
import { Checkbox, Field, Input, Textarea } from "@stackforge/ui/form";
import { useState } from "react";

import { about, FILES, MAX, send } from "../../../shared/ui/files.ts";
import { useApp } from "../../../shared/ui/store.tsx";
import type { publishDocument } from "../actions/publish-document.action.ts";
import type { startUpload } from "../actions/start-upload.action.ts";
import type { updateDocument } from "../actions/update-document.action.ts";

export interface Shown {
  id: string;
  name: string;
  text: string;
  must: boolean;
  file: boolean;
}

export function DocumentDialog(props: {
  /** The document to change; none: a new one. */
  of?: Shown;
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  const app = useApp();
  const { of } = props;
  const upload = useAction<typeof startUpload>("documents.startUpload");
  const publish = useAction<typeof publishDocument>("documents.publish");
  const update = useAction<typeof updateDocument>("documents.update");
  const [name, setName] = useState(of?.name ?? "");
  const [text, setText] = useState(of?.text ?? "");
  const [must, setMust] = useState(of?.must ?? false);
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const file = files[0];
  const empty = !text.trim() && !file && !of?.file;
  const again = of !== undefined && of.must && must && (text.trim() !== of.text || file);

  const save = async () => {
    setSending(true);
    try {
      let sent: { fileKey: string } | undefined;
      if (file) {
        const { fileKey, ...to } = await upload.run(about(file));
        await send(file, to);
        sent = { fileKey };
      }
      const { id } = of
        ? await update.run({
            id: of.id,
            must,
            ...(name.trim() === of.name ? {} : { name }),
            ...(text.trim() === of.text ? {} : { text }),
            ...sent,
          })
        : await publish.run({ name, text, must, ...sent });
      app.say(of ? "Saved" : "Published", name);
      props.onDone(id);
    } catch (error) {
      app.refused(error);
      setSending(false);
    }
  };
  return (
    <Dialog
      title={of ? "Change the document" : "Add a document"}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!name.trim() || empty || sending}
            onClick={() => void save()}
          >
            {sending ? "Sending" : of ? "Save" : "Publish"}
          </Button>
        </>
      }
    >
      <div className="pp-form">
        <Field label="Name">
          {(control) => (
            <Input
              {...control}
              autoFocus
              maxLength={160}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Text">
          {(control) => (
            <Textarea
              {...control}
              rows={7}
              maxLength={20_000}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          )}
        </Field>
        <FileInput
          label={of?.file ? "Replace the file" : "File"}
          hint="Drop it here, or"
          accept={FILES}
          maxSize={MAX}
          value={files}
          onChange={(next) => {
            setFiles(next);
            if (next[0] && !name) setName(next[0].name.replace(/\.\w+$/, "").slice(0, 160));
          }}
        />
        <Checkbox
          label="Everyone says that they read it"
          checked={must}
          onChange={(event) => setMust(event.target.checked)}
        />
        {again ? <p className="fg-muted">Everyone will be asked to read this version.</p> : null}
      </div>
    </Dialog>
  );
}
