// The shared patterns of the base apps this app uses: groups of a list, filters, the empty state,
// a line of settings. Tasks is the reference; the classes are in patterns.css.
import { ArrowDown01Icon, Cancel01Icon, FilterIcon, type IconDefinition } from "@forgeron/icons";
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
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import type { ReactNode } from "react";

interface EmptyProps {
  scene: BlueprintScene;
  title: string;
  text: string;
  action?: ReactNode;
}
export function Empty({ scene, title, text, action }: EmptyProps) {
  return (
    <div className="ap-empty">
      <Blueprint scene={scene} />
      <b>{title}</b>
      <p>{text}</p>
      {action}
    </div>
  );
}

/** While a page has nothing to show yet, or when it could not read it. */
export function Waiting({ error }: { error: Error | undefined }) {
  if (error) return <Empty scene="lost" title="This did not load" text={error.message} />;
  return (
    <div className="ap-empty">
      <PixelLoader label="Loading" />
    </div>
  );
}

interface GroupProps {
  label: string;
  count: number;
  closed?: boolean;
  onToggle?: () => void;
  children: ReactNode;
}
export function Group({ label, count, closed, onToggle, children }: GroupProps) {
  const title = (
    <>
      {label}
      <span className="ap-n">{count}</span>
    </>
  );
  return (
    <section className="ap-group" aria-label={label} data-closed={closed ? "" : undefined}>
      <div className="ap-gh">
        {onToggle ? (
          <button type="button" className="ap-gt" aria-expanded={!closed} onClick={onToggle}>
            {title}
            {closed ? (
              <Icon icon={ArrowDown01Icon} size={12} variant="mono" className="ap-caret" />
            ) : null}
          </button>
        ) : (
          <span className="ap-gt">{title}</span>
        )}
      </div>
      {closed ? null : children}
    </section>
  );
}

export interface FilterField {
  id: string;
  label: string;
  icon: IconDefinition;
  options: ReadonlyArray<{ value: string; label: string; glyph?: ReactNode }>;
}
export type Filters = Readonly<Record<string, readonly string[]>>;

const without = (filters: Filters, id: string): Filters =>
  Object.fromEntries(Object.entries(filters).filter(([key]) => key !== id));

export function flip(filters: Filters, id: string, value: string): Filters {
  const had = filters[id] ?? [];
  const next = had.includes(value) ? had.filter((v) => v !== value) : [...had, value];
  return next.length > 0 ? { ...filters, [id]: next } : without(filters, id);
}

interface FilterProps {
  fields: readonly FilterField[];
  filters: Filters;
  setFilters: (next: Filters) => void;
}

const Options = ({
  field,
  filters,
  setFilters,
}: Omit<FilterProps, "fields"> & { field: FilterField }) =>
  field.options.map((o) => (
    <DropdownMenuCheckboxItem
      key={o.value}
      className="ap-mi"
      checked={filters[field.id]?.includes(o.value) ?? false}
      onCheckedChange={() => setFilters(flip(filters, field.id, o.value))}
      closeOnClick={false}
    >
      {o.glyph}
      <span>{o.label}</span>
    </DropdownMenuCheckboxItem>
  ));

export function FilterButton({ fields, filters, setFilters }: FilterProps) {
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

/** The filters in use, on a line that is there only while there are some. */
export function FilterLine({ fields, filters, setFilters }: FilterProps) {
  const used = fields.filter((f) => filters[f.id]?.length);
  if (used.length === 0) return null;
  return (
    <div className="ap-filters">
      {used.map((f) => {
        const names = filters[f.id]!.map((v) => f.options.find((o) => o.value === v)?.label ?? v);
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
              onClick={() => setFilters(without(filters, f.id))}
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

/** A setting: what it is, what it does, and its control. */
export function Setting(props: { title: string; text?: string; children: ReactNode }) {
  return (
    <div className="ap-set">
      <div>
        <b>{props.title}</b>
        {props.text ? <small>{props.text}</small> : null}
      </div>
      {props.children}
    </div>
  );
}
