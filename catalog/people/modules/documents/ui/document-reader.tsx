// A document beside the list, with who has not read it yet.
import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
  Download01Icon,
  MoreHorizontalIcon,
  Tick02Icon,
} from "@forgeron/icons";
import { navigate, type ResultOf } from "@stackforge/sdk/pages";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { SidePanel } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { useState } from "react";
import { openFile } from "../../../shared/ui/files.ts";
import { Face, Ico, Row } from "../../../shared/ui/parts.tsx";
import { useApp, useRun } from "../../../shared/ui/store.tsx";
import { day } from "../../../shared/ui/words.ts";
import type { readDocument } from "../actions/read-document.action.ts";
import type { remindReaders } from "../actions/remind-readers.action.ts";
import type { updateDocument } from "../actions/update-document.action.ts";
import type { listDocuments } from "../queries/list-documents.query.ts";
import { DocumentDialog } from "./document-dialog.tsx";

export type Shown = ResultOf<typeof listDocuments>["documents"][number];

export const open = (id: string | null) => navigate(id ? `/documents?see=${id}` : "/documents");

export function Reader({ of, onMove }: { of: Shown; onMove: (step: 1 | -1) => void }) {
  const app = useApp();
  const read = useRun<typeof readDocument>("documents.read");
  const remind = useRun<typeof remindReaders>("documents.remind");
  const update = useRun<typeof updateDocument>("documents.update");
  const [told, setTold] = useState(false);
  const [editing, setEditing] = useState(false);
  const missing = of.missing ?? [];
  const archive = () =>
    update.run({ id: of.id, archived: true }, () => {
      app.say("Archived", of.name, () => update.run({ id: of.id, archived: false }));
      open(null);
    });
  return (
    <SidePanel
      label={of.name}
      onClose={() => open(null)}
      bar={
        <>
          <span className="fg-faint">{day(of.publishedOn, app.today)}</span>
          <span className="fg-ap-end">
            <IconButton
              icon={ArrowUp01Icon}
              size="sm"
              label="Previous"
              onClick={() => onMove(-1)}
            />
            <IconButton icon={ArrowDown01Icon} size="sm" label="Next" onClick={() => onMove(1)} />
            {app.hr ? (
              <ActionMenu
                align="end"
                trigger={<IconButton icon={MoreHorizontalIcon} size="sm" label="More" />}
                items={[
                  { id: "edit", label: "Change it" },
                  { id: "archive", label: "Archive it" },
                ]}
                onSelect={(id) => (id === "edit" ? setEditing(true) : archive())}
              />
            ) : null}
            <IconButton
              icon={Cancel01Icon}
              size="sm"
              label="Close (Esc)"
              onClick={() => open(null)}
            />
          </span>
        </>
      }
    >
      <h2 className="fg-ap-title">{of.name}</h2>
      {of.text
        .split(/\n{2,}/)
        .filter(Boolean)
        .map((paragraph, i) => (
          <p className="fg-ap-desc pp-text" key={i}>
            {paragraph}
          </p>
        ))}
      {of.file ? (
        <div>
          <Button onClick={() => openFile("documents.open", of.id, app.refused)}>
            <Icon icon={Download01Icon} size={12} variant="mono" />
            Open the file
          </Button>
        </div>
      ) : null}
      {!of.must || app.me === null ? null : of.read ? (
        <p className="fg-mline fg-muted">
          <Ico icon={Tick02Icon} size={12} />
          You read it. HR sees that you did.
        </p>
      ) : (
        <div>
          <Button
            variant="primary"
            disabled={read.pending}
            onClick={() =>
              read.run({ id: of.id }, () => app.say("Thank you", "HR sees that you read it"))
            }
          >
            I have read it
          </Button>
        </div>
      )}
      {missing.length > 0 ? (
        <div className="fg-ap-sec">
          <div className="fg-ap-sec-h">
            Not read yet <span className="fg-faint">{missing.length}</span>
            <span className="fg-ap-end">
              <Button
                size="sm"
                disabled={told || remind.pending}
                onClick={() =>
                  remind.run({ id: of.id }, (result) => {
                    setTold(true);
                    app.say("Reminder sent", `To ${result.told} of ${missing.length}`);
                  })
                }
              >
                {told ? "Reminded" : "Remind them"}
              </Button>
            </span>
          </div>
          {missing.map((id) => (
            <Row
              key={id}
              lead={<Face id={id} />}
              title={app.people.get(id)?.name ?? "Someone who left"}
              note={app.team(app.people.get(id)?.teamId ?? null)}
              to={`/people?see=${id}`}
            />
          ))}
        </div>
      ) : null}
      {editing ? (
        <DocumentDialog
          of={of}
          onClose={() => setEditing(false)}
          onDone={() => setEditing(false)}
        />
      ) : null}
    </SidePanel>
  );
}
