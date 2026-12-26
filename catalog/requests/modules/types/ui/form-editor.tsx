// The questions of a type: their words, their choices, and whether an answer is needed.
import {
  Attachment01Icon,
  Calendar03Icon,
  Delete02Icon,
  EuroIcon,
  LeftToRightListBulletIcon,
  ListViewIcon,
  TextIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { Switch } from "@stackforge/ui/controls";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";

import type { FieldKind, FormFieldValue } from "../../../shared/flow/form.ts";
import { freshId } from "./fresh-id.ts";

const KINDS: Readonly<Record<FieldKind, readonly [string, IconDefinition]>> = {
  text: ["Short text", TextIcon],
  long: ["Long text", LeftToRightListBulletIcon],
  money: ["Amount", EuroIcon],
  date: ["Date", Calendar03Icon],
  period: ["First and last day", Calendar03Icon],
  choice: ["Choice", ListViewIcon],
  files: ["Files", Attachment01Icon],
};
/** A form asks these once at most: a rule reads them. */
const ONCE: readonly FieldKind[] = ["money", "period", "files"];
const MAX_FIELDS = 20;

interface FormEditorProps {
  fields: readonly FormFieldValue[];
  change: (fields: FormFieldValue[]) => void;
}

export function FormEditor({ fields, change }: FormEditorProps) {
  const edit = (id: string, part: Partial<FormFieldValue>) =>
    change(fields.map((f) => (f.id === id ? { ...f, ...part } : f)));
  const kinds = (Object.keys(KINDS) as FieldKind[]).filter(
    (kind) => !ONCE.includes(kind) || !fields.some((f) => f.kind === kind),
  );
  return (
    <div className="rq-fields">
      {fields.map((f) => (
        <div key={f.id} className="rq-field">
          <Icon icon={KINDS[f.kind][1]} size={14} variant="mono" />
          <span className="rq-names">
            <input
              aria-label="Question"
              maxLength={80}
              value={f.label}
              onChange={(e) => edit(f.id, { label: e.currentTarget.value })}
            />
            {f.kind === "choice" ? (
              <input
                data-rest=""
                aria-label={`Choices of ${f.label}`}
                value={f.options.join(", ")}
                onChange={(e) => edit(f.id, { options: e.currentTarget.value.split(/,\s?/) })}
              />
            ) : (
              <span className="fg-faint">{KINDS[f.kind][0]}</span>
            )}
          </span>
          {f.kind === "files" ? null : (
            <Switch
              label="Needed"
              checked={!f.optional}
              onChange={(e) => edit(f.id, { optional: !e.currentTarget.checked })}
            />
          )}
          <IconButton
            icon={Delete02Icon}
            size="sm"
            label={`Remove ${f.label}`}
            disabled={fields.length === 1}
            onClick={() => change(fields.filter((x) => x.id !== f.id))}
          />
        </div>
      ))}
      {fields.length < MAX_FIELDS ? (
        <span className="rq-add">
          <SelectMenu
            label="Add a question"
            variant="chip"
            placeholder="Add a question"
            value={null}
            onChange={(kind) => {
              if (!kind) return;
              const next: FormFieldValue = {
                id: freshId("f"),
                label: kind === "files" ? "Files" : kind === "period" ? "Dates" : "New question",
                kind: kind as FieldKind,
                options: kind === "choice" ? ["First choice", "Second choice"] : [],
                hint: "",
                placeholder: "",
                optional: kind === "files",
                lead: "",
              };
              change([...fields, next]);
            }}
            options={kinds.map((value) => ({
              value,
              label: KINDS[value][0],
              icon: KINDS[value][1],
            }))}
          />
        </span>
      ) : null}
    </div>
  );
}
