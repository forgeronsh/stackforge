import { ArrowDown01Icon, Cancel01Icon, CustomizeIcon, FilterIcon } from "@forgeron/icons";
import type { IconDefinition } from "@forgeron/icons";
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { Avatar } from "../avatar";
import { Blueprint, type BlueprintScene } from "../blueprint";
import { Button } from "../button";
import { Chip } from "../chip";
import { Segmented, Switch } from "../controls";
import { cx } from "../cx";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../dropdown-menu";
import { Checkbox } from "../form";
import { Icon } from "../icon";
import { SelectMenu, type SelectMenuOption } from "../overlays";
import { Popover } from "../popover";

/* ---------------------------------------------------------------- list */

/** Around a picker in a row: the glyph alone, and its clicks never reach the row. */
export function RowPick({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span
      className="fg-ap-pick"
      title={title}
      // The picker's popup is in a portal: its events still climb the React tree up to the row.
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {children}
    </span>
  );
}

export interface ListGroupProps {
  label: string;
  count: number;
  glyph?: ReactNode;
  closed?: boolean;
  /** Folds or opens the group; without it, the head is only a head. */
  onToggle?: () => void;
  /** The add button, on hover. */
  add?: ReactNode;
  children: ReactNode;
}

/** Rows under a head that stays in sight. */
export function ListGroup(props: ListGroupProps) {
  const head = (
    <>
      {props.glyph}
      {props.label}
      <span className="fg-ap-n">{props.count}</span>
      {props.closed ? (
        <Icon icon={ArrowDown01Icon} size={12} variant="mono" className="fg-ap-caret" />
      ) : null}
    </>
  );
  return (
    <section className="fg-ap-group" aria-label={props.label}>
      <div className="fg-ap-gh">
        {props.onToggle ? (
          <button
            type="button"
            className="fg-ap-gt"
            aria-expanded={!props.closed}
            onClick={props.onToggle}
          >
            {head}
          </button>
        ) : (
          head
        )}
        {props.add}
      </div>
      {props.closed ? null : props.children}
    </section>
  );
}

export interface ListRowProps {
  title: string;
  /** The row's own page: the title is then a link, a plain click still calls `onOpen`. */
  href?: string;
  onOpen?: () => void;
  /** Before the title: pickers in a {@link RowPick}, the reference in `fg-ap-id`. */
  start?: ReactNode;
  /** After the title: plain marks. */
  children?: ReactNode;
  /** Under the keyboard's cursor. */
  current?: boolean;
  /** Shown in the side panel. */
  open?: boolean;
  selected?: boolean;
  /** Draws the check box. */
  onSelect?: () => void;
  /** `data-id`, to find the row again. */
  id?: string;
  className?: string;
}

/** One line of a list; two on a phone, the title then its marks. */
export function ListRow(props: ListRowProps) {
  const open = (event: MouseEvent) => {
    event.stopPropagation();
    if (!props.onOpen || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    props.onOpen();
  };
  return (
    <div
      className={cx("fg-ap-row fg-ap-row-2", props.className)}
      data-id={props.id}
      data-cur={props.current ? "" : undefined}
      data-open={props.open ? "" : undefined}
      data-sel={props.selected ? "" : undefined}
      onClick={() => props.onOpen?.()}
    >
      {props.onSelect ? (
        <span className="fg-ap-sel" onClick={(event) => event.stopPropagation()}>
          <Checkbox
            label=""
            aria-label={`Select ${props.title}`}
            checked={props.selected ?? false}
            onChange={props.onSelect}
          />
        </span>
      ) : null}
      {props.start}
      {props.href ? (
        <a className="fg-ap-t" href={props.href} onClick={open}>
          {props.title}
        </a>
      ) : (
        <button type="button" className="fg-ap-t" onClick={open}>
          {props.title}
        </button>
      )}
      {props.children ? <span className="fg-ap-meta">{props.children}</span> : null}
    </div>
  );
}

export interface NoteRowProps {
  title: string;
  /** The second line. */
  text: string;
  /** When, in words. */
  when: string;
  /** Who did it, or the icon of what happened. */
  who?: string;
  icon?: IconDefinition;
  /** Shown in the reader. */
  open?: boolean;
  read?: boolean;
  /** The second line warns: a deadline. */
  warn?: boolean;
  onOpen: () => void;
}

/** A row of an inbox, two lines, beside its reader. */
export function NoteRow(props: NoteRowProps) {
  return (
    <button
      type="button"
      className="fg-ap-note"
      aria-current={props.open || undefined}
      data-on={props.open ? "" : undefined}
      data-read={props.read ? "" : undefined}
      onClick={props.onOpen}
    >
      {props.who || !props.icon ? (
        <Avatar name={props.who ?? ""} size={20} />
      ) : (
        <span className="fg-ap-note-i">
          <Icon icon={props.icon} size={12} variant="mono" />
        </span>
      )}
      <b>{props.title}</b>
      <time>{props.when}</time>
      <small data-warn={props.warn ? "" : undefined}>{props.text}</small>
    </button>
  );
}

export interface EmptyViewProps {
  scene: BlueprintScene;
  title: string;
  text: string;
  action?: ReactNode;
}

/** A page or a panel with nothing in it. */
export function EmptyView({ scene, title, text, action }: EmptyViewProps) {
  return (
    <div className="fg-ap-empty">
      <Blueprint scene={scene} />
      <b>{title}</b>
      <p>{text}</p>
      {action}
    </div>
  );
}

/* ---------------------------------------------------------------- side panel */

export interface SidePanelProps {
  label: string;
  /** The panel's own bar: the reference on the left, actions in `fg-ap-end`. */
  bar?: ReactNode;
  /** The one place to answer, always in sight. */
  foot?: ReactNode;
  /** Escape closes it, unless something above it (a menu, a dialog, a field) takes the key. */
  onClose: () => void;
  children: ReactNode;
}

const ABOVE = "input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]";

/** What a row holds, beside the list: 460px, the whole page on a phone. The list goes in `fg-ap-main`. */
export function SidePanel(props: SidePanelProps) {
  const close = useRef(props.onClose);
  useEffect(() => {
    close.current = props.onClose;
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(ABOVE)) return;
      if (document.querySelector("[role=dialog], [role=menu], [role=listbox]")) return;
      close.current();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  return (
    <aside className="fg-ap-side" aria-label={props.label}>
      {props.bar ? <div className="fg-ap-bar">{props.bar}</div> : null}
      <div className="fg-ap-d">
        <div className="fg-ap-d-col">{props.children}</div>
      </div>
      {props.foot ? <div className="fg-ap-foot">{props.foot}</div> : null}
    </aside>
  );
}

/* ---------------------------------------------------------------- filters */

export interface FilterField {
  id: string;
  label: string;
  icon: IconDefinition;
  options: ReadonlyArray<{ value: string; label: string; glyph?: ReactNode }>;
}
/** The chosen values, by field. A field without a value is absent. */
export type FilterValues = Readonly<Record<string, ReadonlyArray<string>>>;

export interface FilterProps {
  fields: ReadonlyArray<FilterField>;
  value: FilterValues;
  onChange: (value: FilterValues) => void;
}

function without(filters: FilterValues, id: string): FilterValues {
  return Object.fromEntries(Object.entries(filters).filter(([key]) => key !== id));
}

/** Adds the value to a field, or takes it out. */
export function toggleFilter(filters: FilterValues, id: string, value: string): FilterValues {
  const had = filters[id] ?? [];
  const next = had.includes(value) ? had.filter((v) => v !== value) : [...had, value];
  return next.length ? { ...filters, [id]: next } : without(filters, id);
}

function FilterOptions({
  field,
  value,
  onChange,
}: Omit<FilterProps, "fields"> & { field: FilterField }) {
  return field.options.map((option) => (
    <DropdownMenuCheckboxItem
      className="fg-ap-mi"
      key={option.value}
      checked={value[field.id]?.includes(option.value) ?? false}
      onCheckedChange={() => onChange(toggleFilter(value, field.id, option.value))}
      closeOnClick={false}
    >
      {option.glyph}
      <span>{option.label}</span>
    </DropdownMenuCheckboxItem>
  ));
}

/** The Filter button of a page's bar. */
export function FilterButton({ fields, value, onChange }: FilterProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost" aria-label="Filter">
          <Icon icon={FilterIcon} size={12} variant="mono" />
          <span className="fg-ap-word">Filter</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {fields.map((field) => (
          <DropdownMenuSub key={field.id}>
            <DropdownMenuSubTrigger className="fg-ap-mi">
              <Icon icon={field.icon} size={12} variant="mono" />
              <span>{field.label}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <FilterOptions field={field} value={value} onChange={onChange} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The filters in use, on a line of their own; nothing without a filter. */
export function FilterLine({
  fields,
  value,
  onChange,
  onSave,
}: FilterProps & { onSave?: () => void }) {
  const used = fields.filter((field) => value[field.id]?.length);
  if (!used.length) return null;
  return (
    <div className="fg-ap-filters">
      {used.map((field) => {
        const names = (value[field.id] ?? []).map(
          (v) => field.options.find((option) => option.value === v)?.label ?? v,
        );
        return (
          <span key={field.id} className="fg-ap-fchip">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button">
                  <i>{field.label} is</i>
                  {names.length > 2
                    ? `${names[0]} and ${names.length - 1} more`
                    : names.join(" or ")}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <FilterOptions field={field} value={value} onChange={onChange} />
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              type="button"
              aria-label={`Remove the filter ${field.label}`}
              onClick={() => onChange(without(value, field.id))}
            >
              <Icon icon={Cancel01Icon} size={12} variant="mono" />
            </button>
          </span>
        );
      })}
      <Button size="sm" variant="ghost" onClick={() => onChange({})}>
        Clear
      </Button>
      {onSave ? (
        <Button size="sm" variant="ghost" onClick={onSave}>
          Save as view
        </Button>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------- display options */

export interface DisplayValue {
  layout: "list" | "board";
  group: string;
  order: string;
  /** Closed items are shown. */
  closed: boolean;
  /** The marks shown on each row. */
  marks: ReadonlyArray<string>;
}

export interface DisplayButtonProps {
  value: DisplayValue;
  onChange: (value: DisplayValue) => void;
  /** Without a board, the choice of layout is not drawn. */
  board?: boolean;
  groups?: ReadonlyArray<SelectMenuOption>;
  orders?: ReadonlyArray<SelectMenuOption>;
  marks?: ReadonlyArray<{ value: string; label: string }>;
  /** The words of the switch; `null` when nothing closes in the app. */
  closedLabel?: string | null;
}

/** The Display button of a page's bar: how the same items are shown. */
export function DisplayButton(props: DisplayButtonProps) {
  const { value, closedLabel = "Show closed" } = props;
  const change = (part: Partial<DisplayValue>) => props.onChange({ ...value, ...part });
  const flip = (mark: string) =>
    value.marks.includes(mark) ? value.marks.filter((m) => m !== mark) : [...value.marks, mark];
  return (
    <Popover
      label="Display"
      align="end"
      width={288}
      trigger={
        <Button size="sm" variant="ghost" aria-label="Display">
          <Icon icon={CustomizeIcon} size={12} variant="mono" />
          <span className="fg-ap-word">Display</span>
        </Button>
      }
    >
      <div className="fg-ap-disp">
        {props.board ? (
          <Segmented
            label="Layout"
            options={[
              { value: "list", label: "List" },
              { value: "board", label: "Board" },
            ]}
            value={value.layout}
            onChange={(layout) => change({ layout: layout === "board" ? "board" : "list" })}
          />
        ) : null}
        {props.groups ? (
          <div className="fg-ap-disp-r">
            <span>Group by</span>
            <SelectMenu
              label="Group by"
              size="sm"
              options={props.groups}
              value={value.group}
              onChange={(group) => change({ group: group ?? value.group })}
            />
          </div>
        ) : null}
        {props.orders ? (
          <div className="fg-ap-disp-r">
            <span>Order by</span>
            <SelectMenu
              label="Order by"
              size="sm"
              options={props.orders}
              value={value.order}
              onChange={(order) => change({ order: order ?? value.order })}
            />
          </div>
        ) : null}
        {closedLabel ? (
          <div className="fg-ap-disp-r">
            <span>{closedLabel}</span>
            <Switch
              aria-label={closedLabel}
              checked={value.closed}
              onCheckedChange={(closed: boolean) => change({ closed })}
            />
          </div>
        ) : null}
        {props.marks?.length ? (
          <>
            <span className="fg-ap-l">Shown on each row</span>
            <div className="fg-ap-disp-p">
              {props.marks.map((mark) => {
                const on = value.marks.includes(mark.value);
                return (
                  <Chip key={mark.value} asChild active={on}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => change({ marks: flip(mark.value) })}
                    >
                      {mark.label}
                    </button>
                  </Chip>
                );
              })}
            </div>
          </>
        ) : null}
      </div>
    </Popover>
  );
}
