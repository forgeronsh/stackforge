// The fields of the deals, the companies and the people: those of the CRM, and the added ones.
import { Delete02Icon, Edit02Icon, MoreHorizontalIcon } from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Input } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";
import { useState } from "react";

import type { Field } from "./api.ts";
import { Ask } from "./ask.tsx";
import { useCrm } from "./store.tsx";

const TYPES: Record<Field["type"], string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  choice: "Choice",
  boolean: "Yes or no",
  person: "Person",
  url: "Web address",
};
const KINDS = [
  {
    kind: "deals",
    title: "Deals",
    own: [
      ["Value", "Amount"],
      ["Expected close", "Date"],
      ["Source", "Choice"],
    ],
  },
  {
    kind: "companies",
    title: "Companies",
    own: [
      ["Website", "Web address"],
      ["City", "Text"],
      ["Size", "Choice"],
    ],
  },
  {
    kind: "people",
    title: "People",
    own: [
      ["Job title", "Text"],
      ["Email", "Text"],
      ["Phone", "Text"],
    ],
  },
] as const;
type FieldKind = (typeof KINDS)[number]["kind"];

const optionsOf = (text: string) => [
  ...new Set(
    text
      .split(",")
      .map((option) => option.trim())
      .filter(Boolean),
  ),
];

function AddField({ kind }: { kind: FieldKind }) {
  const { act } = useCrm();
  const [type, setType] = useState<Field["type"]>("text");
  const [choices, setChoices] = useState("");
  const options = optionsOf(choices);
  const add = async (label: string) => {
    const input = { kind, label, type, ...(type === "choice" ? { options } : {}) };
    if (await act("records.defineField", input)) setChoices("");
  };
  return (
    <Ask
      label="Add a field"
      most={100}
      ready={type !== "choice" || options.length > 0}
      onAdd={(label) => void add(label)}
    >
      <SelectMenu
        label="Type"
        size="sm"
        value={type}
        onChange={(value) => setType((value ?? "text") as Field["type"])}
        options={Object.entries(TYPES).map(([value, label]) => ({ value, label }))}
      />
      {type === "choice" ? (
        <Input
          aria-label="Choices"
          placeholder="Choices, with commas between them"
          value={choices}
          onChange={(event) => setChoices(event.target.value)}
        />
      ) : null}
    </Ask>
  );
}

function EditField(props: { kind: FieldKind; field: Field; onClose: () => void }) {
  const { act } = useCrm();
  const { kind, field, onClose } = props;
  const [label, setLabel] = useState(field.label);
  const [choices, setChoices] = useState((field.options ?? []).join(", "));
  const options = optionsOf(choices);
  const choice = field.type === "choice";
  const ready = label.trim() !== "" && (!choice || options.length > 0);
  const save = async () => {
    const input = { kind, fieldId: field.id, label: label.trim(), ...(choice ? { options } : {}) };
    if (ready && (await act("records.editField", input))) onClose();
  };
  return (
    <Dialog
      title="Edit the field"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ready} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="c-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Input
          autoFocus
          aria-label="Name"
          maxLength={100}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
        {choice ? (
          <Input
            aria-label="Choices"
            placeholder="Choices, with commas between them"
            value={choices}
            onChange={(event) => setChoices(event.target.value)}
          />
        ) : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

export function FieldSettings() {
  const { fields, act, say } = useCrm();
  const [editing, setEditing] = useState<{ kind: FieldKind; field: Field } | null>(null);
  const remove = async (kind: FieldKind, field: Field) => {
    const input = { kind, fieldId: field.id };
    if (await act("records.removeField", input))
      say(`${field.label} deleted`, () => act("records.removeField", { ...input, removed: false }));
  };
  return (
    <>
      {KINDS.map(({ kind, title, own }) => (
        <section className="fg-ap-sec" key={kind}>
          <h2 className="fg-ap-sec-h">{title}</h2>
          {own.map(([name, type]) => (
            <div className="c-field" key={name}>
              <b>{name}</b>
              <span className="fg-faint">{type}</span>
              <span className="fg-faint">Built in</span>
            </div>
          ))}
          {fields[kind].map((field) => (
            <div className="c-field" key={field.id}>
              <b>{field.label}</b>
              <span className="fg-faint">{TYPES[field.type]}</span>
              <ActionMenu
                label={`More on ${field.label}`}
                align="end"
                items={[
                  { id: "edit", label: "Edit", icon: Edit02Icon },
                  { id: "delete", label: "Delete", icon: Delete02Icon, danger: true },
                ]}
                onSelect={(id) =>
                  id === "edit" ? setEditing({ kind, field }) : void remove(kind, field)
                }
                trigger={
                  <IconButton
                    icon={MoreHorizontalIcon}
                    label={`More on ${field.label}`}
                    size="sm"
                  />
                }
              />
            </div>
          ))}
          <AddField kind={kind} />
        </section>
      ))}
      {editing ? <EditField {...editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}
