// The shared patterns of the base apps (Tasks is the reference), as the design threads settled them:
// filters, reader rows, empty state. Copied until the kit carries them, then imported from it.
import { Cancel01Icon, FilterIcon, type IconDefinition } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Blueprint, type BlueprintScene } from "@stackforge/ui/blueprint";
import { Button } from "@stackforge/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { Icon } from "@stackforge/ui/icon";
import type { ReactNode } from "react";

// Before the patterns: they change a few of its rules, whichever page is loaded first.
import "@stackforge/ui/styles.css";
import "./patterns.css";

export function Empty({
  scene,
  title,
  text,
  action,
}: {
  scene: BlueprintScene;
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="ap-empty">
      <Blueprint scene={scene} />
      <b>{title}</b>
      <p>{text}</p>
      {action}
    </div>
  );
}

/* ---------------------------------------------------------------- filters */
export interface FieldDef {
  id: string;
  label: string;
  icon: IconDefinition;
  options: Array<{ value: string; label: string; glyph?: ReactNode }>;
}
export type Filters = Record<string, string[]>;
const flip = (f: Filters, id: string, v: string): Filters => {
  const had = f[id] ?? [];
  const next = had.includes(v) ? had.filter((x) => x !== v) : [...had, v];
  const { [id]: _, ...rest } = f;
  return next.length ? { ...f, [id]: next } : rest;
};
const Options = ({
  field,
  filters,
  setFilters,
}: {
  field: FieldDef;
  filters: Filters;
  setFilters: (f: Filters) => void;
}) => (
  <>
    {field.options.map((o) => (
      <DropdownMenuCheckboxItem
        className="ap-mi"
        key={o.value}
        checked={!!filters[field.id]?.includes(o.value)}
        onCheckedChange={() => setFilters(flip(filters, field.id, o.value))}
        closeOnClick={false}
      >
        {o.glyph}
        <span>{o.label}</span>
      </DropdownMenuCheckboxItem>
    ))}
  </>
);
export function FilterButton({
  fields,
  filters,
  setFilters,
}: {
  fields: FieldDef[];
  filters: Filters;
  setFilters: (f: Filters) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button size="sm" variant="ghost" aria-label="Filter">
            <Icon icon={FilterIcon} size={12} variant="mono" />
            <span className="ap-word">Filter</span>
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        {fields.map((f) => (
          <DropdownMenuSub key={f.id}>
            <DropdownMenuSubTrigger className="ap-mi">
              <Icon icon={f.icon} size={12} variant="mono" />
              <span>{f.label}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <Options field={f} filters={filters} setFilters={setFilters} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export function FilterLine({
  fields,
  filters,
  setFilters,
}: {
  fields: FieldDef[];
  filters: Filters;
  setFilters: (f: Filters) => void;
}) {
  const on = fields.filter((f) => filters[f.id]?.length);
  if (!on.length) return null;
  return (
    <div className="ap-filters">
      {on.map((f) => {
        const names = filters[f.id]!.map((v) => f.options.find((o) => o.value === v)?.label ?? v);
        const { [f.id]: _, ...rest } = filters;
        return (
          <span key={f.id} className="ap-fchip">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button type="button">
                    <i>{f.label} is</i>
                    {names.length > 2
                      ? `${names[0]} and ${names.length - 1} more`
                      : names.join(" or ")}
                  </button>
                }
              />
              <DropdownMenuContent>
                <Options field={f} filters={filters} setFilters={setFilters} />
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              type="button"
              aria-label={`Remove the filter ${f.label}`}
              onClick={() => setFilters(rest)}
            >
              <Icon icon={Cancel01Icon} size={12} variant="mono" />
            </button>
          </span>
        );
      })}
      <Button size="sm" variant="ghost" onClick={() => setFilters({})}>
        Clear
      </Button>
    </div>
  );
}

/* ---------------------------------------------------------------- a row of an inbox */
export function NoteRow({
  on,
  read,
  who,
  icon,
  title,
  line,
  when,
  warn,
  onClick,
}: {
  on: boolean;
  read?: boolean;
  who?: string;
  icon?: IconDefinition;
  title: string;
  line: string;
  when: string;
  warn?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="ap-note"
      data-on={on ? "" : undefined}
      data-read={read ? "" : undefined}
      onClick={onClick}
    >
      {who ? (
        <Avatar name={who} size={20} />
      ) : (
        <span className="ap-note-i">
          <Icon icon={icon!} size={12} variant="mono" />
        </span>
      )}
      <b>{title}</b>
      <time>{when}</time>
      <small data-warn={warn ? "" : undefined}>{line}</small>
    </button>
  );
}
