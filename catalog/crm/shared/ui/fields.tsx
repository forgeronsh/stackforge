// The values of a record, changed where they are read: a mark you press, a word you click.
import type { IconDefinition } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Input } from "@stackforge/ui/form";
import { DatePicker } from "@stackforge/ui/overlays";
import { MoneyInput, OptionPicker, PersonPicker } from "@stackforge/ui/pickers";
import { Popover } from "@stackforge/ui/popover";
import { useState, type KeyboardEvent, type ReactNode } from "react";

import type { Stage } from "./api.ts";
import { dayText } from "./format.ts";
import { Face, ic, StageMark } from "./parts.tsx";
import { useCrm } from "./store.tsx";

/** What a picker shows to someone who may not change it. */
const Fixed = ({ children }: { children: ReactNode }) => (
  <span className="c-fixed">{children}</span>
);

export function OwnerPick(props: {
  value: string | null;
  onChange: (id: string | null) => void;
  label?: string;
  locked?: boolean;
}) {
  const { team, who, setup } = useCrm();
  const owner = who(props.value);
  if (props.locked)
    return (
      <Fixed>
        <Face id={props.value} size={16} />
        {owner?.name ?? "Nobody"}
      </Fixed>
    );
  // Someone who left still owns what they owned.
  const people = owner && !team.some((p) => p.id === owner.id) ? [...team, owner] : team;
  return (
    <PersonPicker
      label={props.label ?? "Owner"}
      people={people}
      me={setup.me.id}
      noneLabel="Nobody"
      value={props.value}
      onChange={props.onChange}
    />
  );
}

export const stageOptions = (stages: readonly Stage[]) =>
  stages.map((stage) => ({
    value: stage.id,
    label: stage.name,
    glyph: <StageMark stage={stage} />,
    ...(stage.end === null ? { hint: `${stage.odds}%` } : {}),
  }));

export function StagePick(props: {
  value: string;
  onChange: (id: string) => void;
  locked?: boolean;
  /** Only the stages of an open deal. */
  open?: boolean;
}) {
  const { setup, stage } = useCrm();
  const now = stage(props.value);
  if (props.locked)
    return (
      <Fixed>
        {now ? <StageMark stage={now} /> : null}
        {now?.name}
      </Fixed>
    );
  const stages = props.open ? setup.stages.filter((s) => s.end === null) : setup.stages;
  return (
    <OptionPicker
      label="Stage"
      options={stageOptions(stages)}
      value={props.value}
      onChange={props.onChange}
    />
  );
}

export function DayPick(props: {
  label: string;
  value: string | null;
  onChange: (day: string | null) => void;
  icon?: IconDefinition;
  locked?: boolean;
  /** Said while there is no day. */
  none?: string;
}) {
  const { today } = useCrm().setup;
  const text = props.value === null && props.none ? props.none : dayText(props.value, today);
  const inside = (
    <>
      {props.icon ? ic(props.icon) : null}
      {text}
    </>
  );
  if (props.locked) return <Fixed>{inside}</Fixed>;
  return (
    <DatePicker label={props.label} today={today} value={props.value} onChange={props.onChange}>
      {inside}
    </DatePicker>
  );
}

/** A word you click to change, in a small panel. */
export function TextPick(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  icon?: IconDefinition;
  type?: "text" | "email" | "tel" | "number";
  locked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const inside = (
    <>
      {props.icon ? ic(props.icon) : null}
      {props.value === "" ? (
        <span className="fg-faint">{props.icon || props.locked ? props.label : "Add"}</span>
      ) : (
        <span className="c-cut">{props.value}</span>
      )}
    </>
  );
  if (props.locked) return props.value === "" ? null : <Fixed>{inside}</Fixed>;
  return (
    <Popover
      label={props.label}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setDraft(props.value);
      }}
      trigger={
        <button type="button" className="fg-pbtn" title={props.label}>
          {inside}
        </button>
      }
    >
      <form
        className="fg-bar"
        onSubmit={(event) => {
          event.preventDefault();
          setOpen(false);
          if (draft.trim() !== props.value) props.onChange(draft.trim());
        }}
      >
        <Input
          autoFocus
          aria-label={props.label}
          type={props.type ?? "text"}
          {...(props.type === "number" ? { step: "any" } : {})}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button size="sm" type="submit">
          Save
        </Button>
      </form>
    </Popover>
  );
}

export function MoneyPick(props: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  locked?: boolean;
}) {
  const { money, setup } = useCrm();
  const { currency } = setup.settings;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<number | null>(null);
  if (props.locked) return <Fixed>{money(props.value)}</Fixed>;
  return (
    <Popover
      label={props.label}
      align="end"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setDraft(props.value || null);
      }}
      trigger={
        <button type="button" className="fg-pbtn" title={props.label}>
          {money(props.value)}
        </button>
      }
    >
      <form
        className="fg-bar"
        onSubmit={(event) => {
          event.preventDefault();
          setOpen(false);
          if ((draft ?? 0) !== props.value) props.onChange(draft ?? 0);
        }}
      >
        <MoneyInput
          autoFocus
          label={props.label}
          currencies={[currency]}
          value={{ amount: draft, currency }}
          onChange={(value) => setDraft(value.amount)}
        />
        <Button size="sm" type="submit">
          Save
        </Button>
      </form>
    </Popover>
  );
}

/** A line of text that is its own field: saved when you leave it, or with Enter. */
export function Inline(props: {
  label: string;
  value: string;
  onSave: (value: string) => void;
  className?: string;
  placeholder?: string;
  locked?: boolean;
  /** It keeps what it had rather than being emptied. */
  required?: boolean;
  numeric?: { min: number; max: number };
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (props.locked)
    return props.value === "" ? null : <span className={props.className}>{props.value}</span>;
  const save = () => {
    const text = (draft ?? props.value).trim();
    setDraft(null);
    if (text === props.value || (props.required && text === "")) return;
    const { numeric } = props;
    const number = numeric ? Math.min(numeric.max, Math.max(numeric.min, Number(text))) : 0;
    props.onSave(numeric ? String(number) : text);
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") event.currentTarget.blur();
    if (event.key === "Escape") {
      event.preventDefault();
      setDraft(null);
    }
  };
  return (
    <input
      className={`c-inline ${props.className ?? ""}`}
      aria-label={props.label}
      placeholder={props.placeholder}
      value={draft ?? props.value}
      {...(props.numeric ? { inputMode: "numeric" as const } : {})}
      onChange={(event) =>
        setDraft(props.numeric ? event.target.value.replace(/\D/g, "") : event.target.value)
      }
      onBlur={save}
      onKeyDown={keys}
    />
  );
}
