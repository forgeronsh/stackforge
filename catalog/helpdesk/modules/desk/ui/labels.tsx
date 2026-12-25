import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { useAction } from "@stackforge/sdk/pages";
import { useState } from "react";

import { COLORS, useDesk, type Desk } from "../../../shared/ui/desk.tsx";
import { Nothing } from "../../../shared/ui/parts.tsx";
import type { saveLabel } from "../actions/save-label.action.ts";
import type { SectionProps } from "./inboxes.tsx";

type Label = Desk["labels"][number];
type Color = Label["color"];
const ALL = Object.keys(COLORS) as Color[];

export function Labels({ adding, onAdded }: SectionProps) {
  const desk = useDesk();
  const [editing, setEditing] = useState<Label | null>(null);
  const close = () => {
    setEditing(null);
    onAdded();
  };
  return (
    <div>
      {desk.labels.map((l) => (
        <button key={l.id} type="button" className="hd-saved" onClick={() => setEditing(l)}>
          <i className="hd-swatch" style={{ background: COLORS[l.color].css }} />
          <span className="hd-cut">{l.name}</span>
        </button>
      ))}
      {desk.ready && desk.labels.length === 0 ? (
        <Nothing
          scene="tray"
          title="No label yet"
          text="Labels say what a ticket is about. The reports count them."
        />
      ) : null}
      {adding || editing ? <LabelDialog label={editing} onClose={close} /> : null}
    </div>
  );
}

function LabelDialog({ label, onClose }: { label: Label | null; onClose: () => void }) {
  const desk = useDesk();
  const { run, pending } = useAction<typeof saveLabel>("desk.saveLabel");
  const [name, setName] = useState(label?.name ?? "");
  const [color, setColor] = useState<Color>(label?.color ?? "blue");
  const ready = name.trim() !== "" && !pending;
  const save = async () => {
    const values = { ...(label ? { id: label.id } : {}), name, color };
    if (await desk.attempt(() => run(values), "Label saved")) onClose();
  };
  return (
    <Dialog
      title={label ? "Edit the label" : "New label"}
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={!ready} onClick={() => void save()}>
          {label ? "Save" : "Add"}
        </Button>
      }
    >
      <div className="hd-form">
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
        <div className="hd-swatches" role="group" aria-label="Color">
          {ALL.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={c === color}
              aria-label={c}
              onClick={() => setColor(c)}
            >
              <i style={{ background: COLORS[c].css }} />
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
