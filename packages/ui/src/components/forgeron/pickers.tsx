import { Avatar } from "./avatar";
import { formatShort, parseIso } from "./dates";
import {
  MilestoneGlyph,
  PriorityGlyph,
  ProjectGlyph,
  QuarterGlyph,
  RatingGlyph,
  SizeGlyph,
  StatusGlyph,
  type PriorityLevel,
  type SizeLevel,
  type StatusKind,
} from "./glyphs";
import { useState, type ComponentProps, type ReactNode } from "react";
import { useControllableState } from "./hooks/use-controllable";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./input-group";
import { SelectMenu, type SelectMenuOption } from "./overlays";
import { ProgressRing } from "./trame-marks";
import {
  Select,
  SelectContent,
  SelectFieldLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";

interface PickerBase<T> extends Omit<
  ComponentProps<"div">,
  "onChange" | "defaultValue" | "children" | "className" | "value"
> {
  value?: T;
  defaultValue?: T;
  onChange?: (value: T) => void;
  /** `chip` (default) on a record; `field` in a form. */
  variant?: "chip" | "field";
  /** Shows the mark alone in the chip, for dense rows. */
  markOnly?: boolean;
  /** Opens and closes the list from outside, e.g. from a shortcut. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Drawn in the trigger in place of the value: a row's own mark, when the row is the chip. */
  children?: ReactNode;
  className?: string;
}

const pass = <T,>(
  {
    value,
    defaultValue,
    onChange,
    variant,
    markOnly,
    open,
    onOpenChange,
    children,
    className,
    ...rest
  }: PickerBase<T>,
  parse: (v: string | null) => T,
  show: (v: T) => string,
) => ({
  ...rest,
  variant: variant ?? "chip",
  ...(markOnly ? { markOnly: true } : {}),
  ...(className ? { className: className } : {}),
  ...(value !== undefined ? { value: show(value) } : {}),
  ...(defaultValue !== undefined ? { defaultValue: show(defaultValue) } : {}),
  ...(open !== undefined ? { open: open } : {}),
  ...(onOpenChange ? { onOpenChange: onOpenChange } : {}),
  ...(children !== undefined ? { children: children } : {}),
  onChange: (v: string | null) => onChange?.(parse(v)),
});

/* ---------------------------------------------------------------- option picker */

/** One option of an `OptionPicker`: a typed value, its name, a mark and a hint. */
export interface OptionPickerOption<T extends string | number | null> {
  value: T;
  label: string;
  /** The mark drawn before the name, in the chip and in the list. */
  glyph?: ReactNode;
  /** A quiet note after the name in the list. */
  hint?: string;
}

export interface OptionPickerProps<T extends string | number | null> extends PickerBase<T> {
  /** What the picker is called, for assistive technology and the list. */
  label: string;
  options: ReadonlyArray<OptionPickerOption<T>>;
  /** Drawn in the chip while no option matches the value. */
  placeholder?: string;
  /** Shows 1, 2, 3... before the options: the digits choose them. */
  numbered?: boolean;
  /** What `onChange` reports when the list reports no option. Default: the first option. */
  fallback?: T;
}

/** The value of an option as the list holds it: a string, `_` for null. */
const optionKey = (value: string | number | null) => (value === null ? "_" : String(value));

/**
 * A value with a mark, chosen in a list of options: the base of `PriorityPicker`, `SizePicker` and
 * `QuarterPicker`, which are its presets. Values may be strings, numbers or `null`.
 */
export function OptionPicker<T extends string | number | null>({
  label,
  options,
  placeholder,
  numbered,
  fallback,
  ...props
}: OptionPickerProps<T>) {
  return (
    <SelectMenu
      label={label}
      {...(placeholder ? { placeholder } : {})}
      {...(numbered ? { numbered: true } : {})}
      options={options.map((o) => ({
        value: optionKey(o.value),
        label: o.label,
        ...(o.glyph !== undefined ? { glyph: o.glyph } : {}),
        ...(o.hint !== undefined ? { hint: o.hint } : {}),
      }))}
      data-slot="option-picker"
      {...pass(
        props,
        (v) =>
          options.find((o) => optionKey(o.value) === v)?.value ??
          (fallback !== undefined ? fallback : options[0]!.value),
        optionKey,
      )}
    />
  );
}

/* ---------------------------------------------------------------- status */

export const STATUS_NAMES: Record<StatusKind, string> = {
  backlog: "Backlog",
  todo: "Todo",
  progress: "In Progress",
  review: "In Review",
  done: "Done",
  canceled: "Canceled",
};

export interface StatusPickerProps extends PickerBase<StatusKind> {
  /** The states offered, in order; all six by default. */
  statuses?: ReadonlyArray<StatusKind>;
  /** Other names for the states, e.g. `{ review: "Waiting on client" }`. */
  names?: Partial<Record<StatusKind, string>>;
}

const ALL_STATUSES: ReadonlyArray<StatusKind> = [
  "backlog",
  "todo",
  "progress",
  "review",
  "done",
  "canceled",
];

/** The six states with their glyph, in order; `value` is the state. */
export const statusOptions: ReadonlyArray<SelectMenuOption> = ALL_STATUSES.map((s) => ({
  value: s,
  label: STATUS_NAMES[s],
  glyph: <StatusGlyph status={s} />,
}));

/** Backlog to Done: the glyph tells the state, the digits choose it. */
export function StatusPicker({ statuses = ALL_STATUSES, names, ...props }: StatusPickerProps) {
  return (
    <SelectMenu
      label="Status"
      numbered
      options={statuses.map((s) => ({
        ...statusOptions[ALL_STATUSES.indexOf(s)]!,
        ...(names?.[s] ? { label: names[s] } : {}),
      }))}
      data-slot="status-picker"
      {...pass(
        props,
        (v) => (v ?? "todo") as StatusKind,
        (v) => v,
      )}
    />
  );
}

/* ---------------------------------------------------------------- priority */

export const PRIORITY_NAMES: Record<PriorityLevel, string> = {
  0: "No priority",
  1: "Urgent",
  2: "High",
  3: "Medium",
  4: "Low",
};

export type PriorityPickerProps = PickerBase<PriorityLevel>;

const PRIORITY_OPTIONS: ReadonlyArray<OptionPickerOption<PriorityLevel>> = (
  [0, 1, 2, 3, 4] as const
).map((p) => ({ value: p, label: PRIORITY_NAMES[p], glyph: <PriorityGlyph level={p} /> }));

/** No priority to Low with their bars; `value` is the level as a string. */
export const priorityOptions: ReadonlyArray<SelectMenuOption> = PRIORITY_OPTIONS.map((o) => ({
  ...o,
  value: String(o.value),
}));

/** No priority, Urgent, High, Medium, Low: bars, and an ink square for urgent. A preset of `OptionPicker`. */
export function PriorityPicker(props: PriorityPickerProps) {
  return (
    <OptionPicker
      label="Priority"
      options={PRIORITY_OPTIONS}
      fallback={0}
      data-slot="priority-picker"
      {...props}
    />
  );
}

/* ---------------------------------------------------------------- size */

export const SIZE_NAMES: Record<SizeLevel, string> = {
  0: "No estimate",
  1: "XS",
  2: "S",
  3: "M",
  4: "L",
  5: "XL",
};

export interface SizePickerProps extends PickerBase<SizeLevel> {
  /** Points shown next to each size, e.g. `[0, 1, 2, 3, 5, 8]`; none by default. */
  points?: ReadonlyArray<number>;
}

const sizePickerOptions = (points?: ReadonlyArray<number>): OptionPickerOption<SizeLevel>[] =>
  ([0, 1, 2, 3, 4, 5] as const).map((l) => {
    const pts = points?.[l];
    return {
      value: l,
      label: SIZE_NAMES[l],
      glyph: <SizeGlyph level={l} />,
      ...(pts !== undefined && l > 0 ? { hint: `${pts} pt` } : {}),
    };
  });

/** XS to XL (and no estimate) with their triangle; `points` adds “n pt” hints. */
export const sizeOptions = (points?: ReadonlyArray<number>): SelectMenuOption[] =>
  sizePickerOptions(points).map((o) => ({ ...o, value: String(o.value) }));

/** The estimate of a piece of work, XS to XL: Linear's triangle, filled from its base. A preset of `OptionPicker`. */
export function SizePicker({ points, ...props }: SizePickerProps) {
  return (
    <OptionPicker
      label="Size"
      options={sizePickerOptions(points)}
      fallback={0}
      data-slot="size-picker"
      {...props}
    />
  );
}

/* ---------------------------------------------------------------- quarter */

const QUARTER_MONTHS = ["Jan – Mar", "Apr – Jun", "Jul – Sep", "Oct – Dec"];

export interface QuarterPickerProps extends PickerBase<string | null> {
  /** The years offered, e.g. `[2026, 2027]`; values read `2026-Q4`. */
  years: ReadonlyArray<number>;
  /** Offers "No quarter". */
  clearable?: boolean;
}

const quarterPickerOptions = (years: ReadonlyArray<number>): OptionPickerOption<string | null>[] =>
  years.flatMap((y) =>
    ([1, 2, 3, 4] as const).map((q) => ({
      value: `${y}-Q${q}`,
      label: `Q${q} ${y}`,
      glyph: <QuarterGlyph quarter={q} />,
      hint: QUARTER_MONTHS[q - 1]!,
    })),
  );

/** The four quarters of each year, `2026-Q4`, with the months as hint. */
export const quarterOptions = (years: ReadonlyArray<number>): SelectMenuOption[] =>
  quarterPickerOptions(years).map((o) => ({ ...o, value: optionKey(o.value) }));

/** A quarter of a year, `2026-Q4`: the four cells mark which one. A preset of `OptionPicker`. */
export function QuarterPicker({ years, clearable, ...props }: QuarterPickerProps) {
  const options = quarterPickerOptions(years);
  return (
    <OptionPicker
      label="Quarter"
      placeholder="Quarter"
      options={clearable ? [{ value: null, label: "No quarter" }, ...options] : options}
      fallback={null}
      data-slot="quarter-picker"
      {...props}
    />
  );
}

/* ---------------------------------------------------------------- person */

export interface Person {
  id: string;
  name: string;
  /** A team, a role: shown at the end of the row. */
  hint?: string;
  /** A picture, else the initials. */
  src?: string;
}

export interface PersonPickerProps extends PickerBase<string | null> {
  /** The question: "Assignee", "Author", "Owner". */
  label?: string;
  people: ReadonlyArray<Person>;
  /** The person viewing: marked "(you)" and listed first. */
  me?: string;
  /** The entry for nobody, e.g. "No assignee"; absent, someone must be chosen. */
  noneLabel?: string;
}

/** The people with their avatar, `me` first and marked “(you)”; `value` is the id. */
export const personOptions = (people: ReadonlyArray<Person>, me?: string): SelectMenuOption[] =>
  (me ? [...people.filter((p) => p.id === me), ...people.filter((p) => p.id !== me)] : people).map(
    (p) => ({
      value: p.id,
      label: p.id === me ? `${p.name} (you)` : p.name,
      glyph: <Avatar name={p.name} size={16} {...(p.src ? { src: p.src } : {})} />,
      ...(p.hint ? { hint: p.hint } : {}),
    }),
  );

/** Someone from the workspace: an assignee, an author, an owner. Typing a name jumps to it. */
export function PersonPicker({
  label = "Assignee",
  people,
  me,
  noneLabel,
  ...props
}: PersonPickerProps) {
  const options = personOptions(people, me);
  return (
    <SelectMenu
      label={label}
      placeholder={noneLabel ?? label}
      options={
        noneLabel
          ? [{ value: "_", label: noneLabel, glyph: <span className="fg-av-none" /> }, ...options]
          : options
      }
      data-slot="person-picker"
      {...pass(
        props,
        (v) => (v === "_" ? null : v),
        (v) => v ?? "_",
      )}
    />
  );
}

/* ---------------------------------------------------------------- labels */

export interface LabelOption {
  value: string;
  label: string;
  /** Any CSS colour: the square before the name. */
  color: string;
}

export interface LabelPickerProps extends Omit<
  ComponentProps<"button">,
  "onChange" | "defaultValue" | "children" | "className" | "value"
> {
  labels: ReadonlyArray<LabelOption>;
  value?: ReadonlyArray<string>;
  defaultValue?: ReadonlyArray<string>;
  onChange?: (value: string[]) => void;
  /** `chip` (default) on a record; `field` in a form, 32px with its caret. */
  variant?: "chip" | "field";
  /** Opens and closes the list from outside, e.g. from a shortcut. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Drawn in the trigger in place of the chosen labels. */
  children?: ReactNode;
  className?: string;
}

/** Several labels at once: the list stays open while they are ticked. */
export function LabelPicker({
  labels,
  value,
  defaultValue,
  onChange,
  variant = "chip",
  open,
  onOpenChange,
  children,
  className,
  ...rest
}: LabelPickerProps) {
  const byValue = new Map(labels.map((l) => [l.value, l]));
  const swatch = (l: LabelOption) => (
    <span className="fg-swatch-mark" style={{ background: l.color }} />
  );
  return (
    <Select
      multiple
      items={labels.map((l) => ({ value: l.value, label: l.label }))}
      {...(value !== undefined ? { value: [...value] } : {})}
      {...(defaultValue !== undefined ? { defaultValue: [...defaultValue] } : {})}
      onValueChange={(next) => onChange?.(next as string[])}
      {...(open !== undefined ? { open } : {})}
      {...(onOpenChange ? { onOpenChange: (next: boolean) => onOpenChange(next) } : {})}
    >
      <SelectFieldLabel className="fg-sr">Labels</SelectFieldLabel>
      <SelectTrigger data-slot="label-picker" {...rest} variant={variant} className={className}>
        {children ?? (
          <SelectValue>
            {(chosen: string[]) =>
              chosen.length === 0 ? (
                <span className="fg-selm-empty">Labels</span>
              ) : (
                chosen.map((v) => {
                  const l = byValue.get(v);
                  return l ? (
                    <span key={v} className="fg-label-chip">
                      {swatch(l)}
                      {l.label}
                    </span>
                  ) : null;
                })
              )
            }
          </SelectValue>
        )}
      </SelectTrigger>
      <SelectContent>
        {labels.map((l) => (
          <SelectItem key={l.value} value={l.value} checkbox glyph={swatch(l)}>
            {l.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/* ---------------------------------------------------------------- cycle */

/** A cycle of work, Linear's sprint: two weeks from `start` to `end` (ISO dates, both included). */
export interface Cycle {
  id: string;
  number: number;
  /** Shown in place of "Cycle 12". */
  name?: string;
  start: string;
  end: string;
}

const DAY = 86_400_000;

/** How far into a cycle `today` is, 0 to 100: 0 before it starts, 100 once it has ended. */
export function cycleElapsed(cycle: Cycle, today: string): number {
  const start = parseIso(cycle.start).getTime();
  const days = (parseIso(cycle.end).getTime() - start) / DAY + 1;
  const done = (parseIso(today).getTime() - start) / DAY;
  return Math.round(Math.min(Math.max(done / days, 0), 1) * 100);
}

export interface CyclePickerProps extends PickerBase<string | null> {
  cycles: ReadonlyArray<Cycle>;
  /** The day that says which cycle is current, ISO; today by default. */
  today?: string;
  /** Offers "No cycle". */
  clearable?: boolean;
}

const isoToday = () => new Date().toISOString().slice(0, 10);

/** The cycles with their ring, lit as far as each has run; `value` is the id. */
export const cycleOptions = (
  cycles: ReadonlyArray<Cycle>,
  today = isoToday(),
): OptionPickerOption<string>[] =>
  cycles.map((c) => {
    const elapsed = cycleElapsed(c, today);
    const dates = `${formatShort(c.start)} – ${formatShort(c.end)}`;
    return {
      value: c.id,
      label: c.name ?? `Cycle ${c.number}`,
      glyph: <ProgressRing value={elapsed} size="sm" />,
      hint: elapsed > 0 && elapsed < 100 ? `Current · ${dates}` : dates,
    };
  });

/** A cycle, Linear's way: its ring lit as far as it has run, the dates as hint, the current one named. */
export function CyclePicker({ cycles, today, clearable, ...props }: CyclePickerProps) {
  const options: OptionPickerOption<string | null>[] = cycleOptions(cycles, today);
  return (
    <OptionPicker
      label="Cycle"
      placeholder="Cycle"
      options={clearable ? [{ value: null, label: "No cycle" }, ...options] : options}
      fallback={null}
      data-slot="cycle-picker"
      {...props}
    />
  );
}

/* ---------------------------------------------------------------- project */

export interface Project {
  id: string;
  name: string;
  /** Any CSS colour for its box; ink by default. */
  color?: string;
  /** A lead, a team: shown at the end of the row. */
  hint?: string;
}

export interface ProjectPickerProps extends PickerBase<string | null> {
  projects: ReadonlyArray<Project>;
  /** Offers "No project". */
  clearable?: boolean;
}

/** A project, with Linear's box in its colour; `value` is the id. */
export function ProjectPicker({ projects, clearable, ...props }: ProjectPickerProps) {
  const options: OptionPickerOption<string | null>[] = projects.map((p) => ({
    value: p.id,
    label: p.name,
    glyph: <ProjectGlyph {...(p.color ? { color: p.color } : {})} />,
    ...(p.hint ? { hint: p.hint } : {}),
  }));
  return (
    <OptionPicker
      label="Project"
      placeholder="Project"
      options={clearable ? [{ value: null, label: "No project" }, ...options] : options}
      fallback={null}
      data-slot="project-picker"
      {...props}
    />
  );
}

/* ---------------------------------------------------------------- milestone */

export interface Milestone {
  id: string;
  name: string;
  /** 0 to 100: how much of it is done. */
  progress: number;
  /** Its target date, ISO. */
  target?: string;
}

export interface MilestonePickerProps extends PickerBase<string | null> {
  milestones: ReadonlyArray<Milestone>;
  /** Offers "No milestone". */
  clearable?: boolean;
}

/** A milestone of a project: Linear's diamond filled as far as it is done, its target date as hint. */
export function MilestonePicker({ milestones, clearable, ...props }: MilestonePickerProps) {
  const options: OptionPickerOption<string | null>[] = milestones.map((m) => ({
    value: m.id,
    label: m.name,
    glyph: <MilestoneGlyph progress={m.progress} />,
    hint: m.target ? `${m.progress}% · ${formatShort(m.target)}` : `${m.progress}%`,
  }));
  return (
    <OptionPicker
      label="Milestone"
      placeholder="Milestone"
      options={clearable ? [{ value: null, label: "No milestone" }, ...options] : options}
      fallback={null}
      data-slot="milestone-picker"
      {...props}
    />
  );
}

/* ---------------------------------------------------------------- rating */

export interface RatingPickerProps extends PickerBase<number> {
  /** The most stars; 5 by default. */
  max?: number;
}

/** Attio's rating: 1 to `max` stars or none, the digit typed is the number of stars. `value` is the number of stars. */
export function RatingPicker({ max = 5, ...props }: RatingPickerProps) {
  // 1 to max first, so that the digit is the number of stars; no rating last
  const options: OptionPickerOption<number>[] = [
    ...Array.from({ length: max }, (_, i) => i + 1),
    0,
  ].map((n) => ({
    value: n,
    label: n === 0 ? "No rating" : n === 1 ? "1 star" : `${n} stars`,
    glyph: <RatingGlyph value={n} max={max} size={10} />,
  }));
  return (
    <OptionPicker
      label="Rating"
      options={options}
      numbered
      fallback={0}
      data-slot="rating-picker"
      {...props}
    />
  );
}

/* ---------------------------------------------------------------- record */

/** A record another one points to, as in Attio: a company, a deal, a contact. */
export interface RecordRef {
  id: string;
  name: string;
  /** A domain, a stage: shown at the end of the row. */
  hint?: string;
  /** A logo, else the initials. */
  src?: string;
}

export interface RecordPickerProps extends PickerBase<string | null> {
  /** What the records are: "Company", "Deal", "Contact". */
  label: string;
  records: ReadonlyArray<RecordRef>;
  /** The entry for none, e.g. "No company"; absent, one must be chosen. */
  noneLabel?: string;
}

/** A link to another record, Attio's relation: its logo or initials, its domain as hint. Typing a name jumps to it. */
export function RecordPicker({ label, records, noneLabel, ...props }: RecordPickerProps) {
  const options: OptionPickerOption<string | null>[] = records.map((r) => ({
    value: r.id,
    label: r.name,
    glyph: <Avatar name={r.name} size={16} {...(r.src ? { src: r.src } : {})} />,
    ...(r.hint ? { hint: r.hint } : {}),
  }));
  return (
    <OptionPicker
      label={label}
      placeholder={noneLabel ?? label}
      options={
        noneLabel
          ? [{ value: null, label: noneLabel, glyph: <span className="fg-av-none" /> }, ...options]
          : options
      }
      fallback={null}
      data-slot="record-picker"
      {...props}
    />
  );
}

/* ---------------------------------------------------------------- money */

/** An amount in a currency: `amount` null while the field is empty. */
export interface Money {
  amount: number | null;
  /** An ISO 4217 code: EUR, USD. */
  currency: string;
}

export interface MoneyInputProps extends Omit<
  ComponentProps<"input">,
  "value" | "defaultValue" | "onChange" | "className" | "type" | "size"
> {
  value?: Money;
  defaultValue?: Money;
  onChange?: (value: Money) => void;
  /** The currencies offered, ISO codes; EUR, USD, GBP, CHF by default. */
  currencies?: ReadonlyArray<string>;
  /** How the amount reads once typed; the browser's by default. */
  locale?: string;
  /** Names the field for assistive technology. Default "Amount". */
  label?: string;
  className?: string;
}

const symbolOf = (currency: string, locale?: string) =>
  new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "narrowSymbol" })
    .formatToParts(0)
    .find((p) => p.type === "currency")?.value ?? currency;

const digitsOf = (currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits ?? 2;

/** The amount a person typed: spaces and thousands marks dropped, a comma or a dot for the decimals. */
export function parseAmount(text: string): number | null {
  const clean = text.replace(/[\s\u00a0\u202f']/g, "");
  if (clean === "") return null;
  const decimal = Math.max(clean.lastIndexOf(","), clean.lastIndexOf("."));
  const whole = decimal < 0 ? clean : clean.slice(0, decimal).replace(/[.,]/g, "");
  const part = decimal < 0 ? "" : clean.slice(decimal + 1);
  const n = Number(`${whole}.${part || "0"}`);
  return Number.isFinite(n) ? n : null;
}

/** An amount as it reads once typed, with the currency's decimals. */
export function formatAmount(amount: number | null, currency: string, locale?: string): string {
  if (amount === null) return "";
  const digits = digitsOf(currency);
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount);
}

/**
 * An amount and its currency, as in Attio's currency field: the currency is a chip with its
 * symbol, the amount reads with thousands and decimals once the field is left.
 */
export function MoneyInput({
  value,
  defaultValue,
  onChange,
  currencies = ["EUR", "USD", "GBP", "CHF"],
  locale,
  label = "Amount",
  className,
  onBlur,
  onFocus,
  ...rest
}: MoneyInputProps) {
  const [money, setMoney] = useControllableState<Money>({
    value,
    defaultValue: defaultValue ?? { amount: null, currency: currencies[0] ?? "EUR" },
    onChange,
  });
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <InputGroup data-slot="money-input" className={className}>
      <InputGroupAddon>
        <SelectMenu
          label="Currency"
          variant="chip"
          value={money.currency}
          onChange={(c) => c && setMoney({ ...money, currency: c })}
          options={currencies.map((c) => {
            const symbol = symbolOf(c, locale);
            return {
              value: c,
              label: c,
              // a currency with no symbol of its own (CHF) shows its code once
              ...(symbol !== c ? { glyph: <span className="fg-money-symbol">{symbol}</span> } : {}),
            };
          })}
        />
      </InputGroupAddon>
      <InputGroupInput
        inputMode="decimal"
        aria-label={label}
        {...rest}
        value={draft ?? formatAmount(money.amount, money.currency, locale)}
        onFocus={(event) => {
          setDraft(money.amount === null ? "" : String(money.amount));
          onFocus?.(event);
        }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={(event) => {
          if (draft !== null) setMoney({ ...money, amount: parseAmount(draft) });
          setDraft(null);
          onBlur?.(event);
        }}
        className="fg-money-amount"
      />
    </InputGroup>
  );
}
