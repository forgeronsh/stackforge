// The papers of a person: only they and HR open them.
import { Delete02Icon, Doc01Icon, Download01Icon } from "@forgeron/icons";
import { useAction } from "@stackforge/sdk/pages";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { FileInput } from "@stackforge/ui/file-input";
import { Field, Input } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { DatePicker } from "@stackforge/ui/overlays";
import { useState } from "react";
import { about, FILES, MAX, openFile, send } from "./files.ts";
import { Group, Ico, Row } from "./parts.tsx";
import { useApp, useData, useRun, type Entry } from "./store.tsx";
import { day } from "./words.ts";
import type {
  addPaper,
  listPapers,
  removePaper,
  startUpload,
} from "../../modules/documents/index.ts";

export function PapersTab({ of }: { of: Entry }) {
  const app = useApp();
  const papers = useData<typeof listPapers>("documents.papers", { personId: of.id }).data;
  const { run, pending } = useRun<typeof removePaper>("documents.removePaper");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  if (!papers) return null;
  const add = (
    <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
      Add
    </Button>
  );
  return (
    <>
      <Group title="Documents" end={app.hr ? add : null}>
        {papers.length === 0 ? (
          <EmptyView
            scene="tray"
            title="No document yet"
            text="Contracts, interviews and certificates land here."
          />
        ) : null}
        {papers.map((paper) => (
          <Row
            key={paper.id}
            lead={<Ico icon={Doc01Icon} />}
            title={paper.name}
            note={day(paper.on, app.today)}
            end={
              <>
                <IconButton
                  icon={Download01Icon}
                  size="sm"
                  label={`Open ${paper.name}`}
                  onClick={() => openFile("documents.openPaper", paper.id, app.refused)}
                />
                {app.hr ? (
                  <IconButton
                    icon={Delete02Icon}
                    size="sm"
                    label={`Remove ${paper.name}`}
                    onClick={() => setRemoving(paper)}
                  />
                ) : null}
              </>
            }
          />
        ))}
      </Group>
      {adding ? <PaperDialog of={of} onClose={() => setAdding(false)} /> : null}
      {removing ? (
        <Dialog
          title={`Remove “${removing.name}”?`}
          description="The file is deleted for good."
          onClose={() => setRemoving(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={pending}
                onClick={() =>
                  run({ id: removing.id }, () => {
                    app.say("Removed", removing.name);
                    setRemoving(null);
                  })
                }
              >
                Remove
              </Button>
            </>
          }
        />
      ) : null}
    </>
  );
}

function PaperDialog({ of, onClose }: { of: Entry; onClose: () => void }) {
  const app = useApp();
  const upload = useAction<typeof startUpload>("documents.startUpload");
  const add = useAction<typeof addPaper>("documents.addPaper");
  const [files, setFiles] = useState<File[]>([]);
  const [name, setName] = useState("");
  const [on, setOn] = useState<string | null>(app.today);
  const [sending, setSending] = useState(false);
  const file = files[0];
  const save = async () => {
    setSending(true);
    try {
      const { fileKey, ...to } = await upload.run(about(file!));
      await send(file!, to);
      await add.run({ personId: of.id, name: name.trim(), on: on!, fileKey });
      app.say("Added", `Only ${of.name} and HR open it.`);
      onClose();
    } catch (error) {
      app.refused(error);
      setSending(false);
    }
  };
  return (
    <Dialog
      title={`Add a document for ${of.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!file || !name.trim() || !on || sending}
            onClick={() => void save()}
          >
            {sending ? "Sending" : "Add"}
          </Button>
        </>
      }
    >
      <div className="pp-form">
        <FileInput
          label="File"
          hint="Drop it here, or"
          accept={FILES}
          maxSize={MAX}
          value={files}
          onChange={(next) => {
            setFiles(next);
            if (next[0] && !name) setName(next[0].name.replace(/\.\w+$/, "").slice(0, 160));
          }}
        />
        <div className="pp-two">
          <Field label="Name">
            {(control) => (
              <Input
                {...control}
                maxLength={160}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field label="Date">
            {() => (
              <DatePicker
                label="Date"
                variant="field"
                today={app.today}
                value={on}
                onChange={setOn}
              />
            )}
          </Field>
        </div>
      </div>
    </Dialog>
  );
}
