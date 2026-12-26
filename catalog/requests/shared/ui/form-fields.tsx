// The questions of a type, as controls: the form of a request, and its preview in the editor.
import { DatePicker, SelectMenu } from "@stackforge/ui/overlays";
import { FileInput } from "@stackforge/ui/file-input";
import { Field, Input, Textarea } from "@stackforge/ui/form";
import { MoneyInput, parseAmount } from "@stackforge/ui/pickers";
import type { ReactNode } from "react";

import type { FormFieldValue, ValuesOf } from "../flow/form.ts";
import { sayError } from "./notices.ts";

const MAX_FILE = 25 * 1024 * 1024;

interface FormFieldsProps {
  fields: readonly FormFieldValue[];
  values: ValuesOf;
  change: (more: Record<string, string>) => void;
  /** Files chosen here, not sent yet. */
  files?: File[];
  setFiles?: (files: File[]) => void;
  /** The files the request already has, drawn above the drop target. */
  joined?: ReactNode;
}

type Common = Pick<FormFieldsProps, "values" | "change"> & { field: FormFieldValue };

function Period({ values, change }: Omit<Common, "field">) {
  const { from, to } = values;
  return (
    <div className="rq-period">
      <Field label="First day">
        {() => (
          <DatePicker
            variant="field"
            label="First day"
            presets={[]}
            value={from || null}
            onChange={(d) => change({ from: d ?? "", ...(d && (!to || to < d) ? { to: d } : {}) })}
          />
        )}
      </Field>
      <Field label="Last day">
        {() => (
          <DatePicker
            variant="field"
            label="Last day"
            presets={[]}
            value={to || null}
            onChange={(d) => change({ to: d ?? "", ...(d && from && from > d ? { from: d } : {}) })}
          />
        )}
      </Field>
    </div>
  );
}

function One({ field: f, values, change }: Common) {
  const value = values[f.id] ?? "";
  const set = (next: string | null) => change({ [f.id]: next ?? "" });
  const setAmount = (amount: number | null) => set(amount === null ? "" : String(amount));
  return (
    <Field
      label={
        f.optional ? (
          <>
            {f.label} <span className="fg-faint">optional</span>
          </>
        ) : (
          f.label
        )
      }
      hint={f.hint}
    >
      {(control) => {
        const text = {
          ...control,
          placeholder: f.placeholder,
          value,
          onChange: (e: { currentTarget: { value: string } }) => set(e.currentTarget.value),
        };
        if (f.kind === "long") return <Textarea {...text} rows={3} maxLength={4000} />;
        if (f.kind === "money")
          return (
            <MoneyInput
              {...control}
              label={f.label}
              locale="en-US"
              currencies={["EUR"]}
              value={{ amount: value ? Number(value) : null, currency: "EUR" }}
              onChange={(m) => setAmount(m.amount)}
              // The steps beside the form follow the amount while it is typed.
              onInput={(e) => setAmount(parseAmount(e.currentTarget.value))}
            />
          );
        if (f.kind === "choice")
          return (
            <SelectMenu
              label={f.label}
              placeholder="Choose"
              value={value || null}
              onChange={set}
              options={f.options.filter(Boolean).map((o) => ({ value: o, label: o }))}
            />
          );
        if (f.kind === "date")
          return (
            <DatePicker
              variant="field"
              label={f.label}
              presets={[]}
              value={value || null}
              onChange={set}
            />
          );
        return <Input {...text} maxLength={200} />;
      }}
    </Field>
  );
}

export function FormFields(props: FormFieldsProps) {
  const { fields, values, change, files = [], setFiles, joined } = props;
  return fields.map((f) => {
    if (f.kind === "period") return <Period key={f.id} values={values} change={change} />;
    if (f.kind !== "files") return <One key={f.id} field={f} values={values} change={change} />;
    return (
      <div key={f.id} className="fg-field">
        <span className="fg-field-label">
          {f.label} <span className="fg-faint">optional</span>
        </span>
        {joined}
        <FileInput
          label={f.label}
          multiple
          maxSize={MAX_FILE}
          maxFiles={10}
          value={files}
          onChange={(next) => setFiles?.(next)}
          onReject={() => sayError(new Error("Ten files at most, of 25 MB each."))}
        />
        {f.hint ? <span className="rq-sub">{f.hint}</span> : null}
      </div>
    );
  });
}
