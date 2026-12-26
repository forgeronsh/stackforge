// The fields that the managers added: shown in a table, changed on a record by their type.
import { Switch } from "@stackforge/ui/controls";
import { OptionPicker } from "@stackforge/ui/pickers";
import type { ReactNode } from "react";

import type { Field } from "./api.ts";
import { DayPick, OwnerPick, TextPick } from "./fields.tsx";
import { dayText } from "./format.ts";
import type { Crm } from "./store.tsx";
import type { Column } from "./table.tsx";

export type CustomValue = string | number | boolean | string[];
export type Custom = Readonly<Record<string, CustomValue>>;

function text(field: Field, value: CustomValue | undefined, crm: Crm): string {
  if (value === undefined || value === "") return "";
  if (field.type === "boolean") return value ? "Yes" : "";
  if (field.type === "date") return dayText(String(value), crm.setup.today);
  if (field.type === "person") return crm.who(String(value))?.name ?? "";
  if (field.type === "number") return Number(value).toLocaleString("en-US");
  return Array.isArray(value) ? value.join(", ") : String(value);
}

export const customColumns = <T extends { custom: Custom }>(
  fields: readonly Field[],
  crm: Crm,
): Column<T>[] =>
  fields.map((field) => ({
    key: field.id,
    label: field.label,
    num: field.type === "number",
    cell: (row) => text(field, row.custom[field.id], crm),
  }));

/** The value of a field on a record, as its type is changed. */
export function CustomPick(props: {
  field: Field;
  value: CustomValue | undefined;
  onChange: (value: CustomValue | null) => void;
  locked: boolean;
  crm: Crm;
}): ReactNode {
  const { field, value, onChange, locked } = props;
  const word = value === undefined ? "" : String(value);
  if (field.type === "boolean")
    return (
      <Switch
        label={<span className="fg-sr-only">{field.label}</span>}
        checked={value === true}
        disabled={locked}
        onChange={(event) => onChange(event.target.checked)}
      />
    );
  if (locked) return <span className="c-fixed">{text(field, value, props.crm)}</span>;
  if (field.type === "date")
    return <DayPick label={field.label} value={word || null} none="Add" onChange={onChange} />;
  if (field.type === "person")
    return <OwnerPick label={field.label} value={word || null} onChange={onChange} />;
  if (field.type === "choice")
    return (
      <OptionPicker
        label={field.label}
        placeholder="Add"
        value={word || null}
        options={[
          { value: null, label: "None" },
          ...(field.options ?? []).map((option) => ({ value: option, label: option })),
        ]}
        onChange={onChange}
      />
    );
  const number = field.type === "number";
  return (
    <TextPick
      label={field.label}
      value={word}
      type={number ? "number" : "text"}
      onChange={(next) => onChange(next === "" ? null : number ? Number(next) : next)}
    />
  );
}
