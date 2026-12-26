// The table of the records: a head that stays, a check box, cells changed in place, totals.
import { XIcon } from "@forgeron/icons";
import { Checkbox } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@stackforge/ui/table";
import { useEffect, useRef, type ReactNode } from "react";

import { useCrm } from "./store.tsx";

export interface Column<T> {
  key: string;
  label: string;
  cell: (row: T) => ReactNode;
  /** The column cannot be sorted. */
  still?: boolean;
  num?: boolean;
  foot?: ReactNode;
}
export interface Sort {
  key: string;
  dir: "asc" | "desc";
}

export function RecordTable<T extends { id: string; name: string }>(props: {
  rows: readonly T[];
  columns: readonly Column<T>[];
  total: number;
  picked: ReadonlySet<string>;
  onPick: (ids: ReadonlySet<string>) => void;
  onOpen: (row: T) => void;
  open: string | null;
  sort: Sort | null;
  onSort: (sort: Sort | null) => void;
  /** Asks for more rows, when the end is in sight. */
  onMore?: (() => void) | undefined;
}) {
  const { rows, columns, picked, onPick, sort } = props;
  // Selecting is for acting on several at once.
  const picks = useCrm().can.write;
  const all = rows.length > 0 && rows.every((row) => picked.has(row.id));
  const some = rows.filter((row) => picked.has(row.id)).length;
  const press = (key: string) => {
    if (sort?.key !== key) return props.onSort({ key, dir: "asc" });
    return props.onSort(sort.dir === "asc" ? { key, dir: "desc" } : null);
  };
  const flip = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    onPick(next);
  };
  const order = (key: string) =>
    sort?.key !== key ? undefined : sort.dir === "asc" ? "ascending" : "descending";
  return (
    <Table className="fg-table-bare c-table">
      <TableHeader>
        <TableRow>
          {picks ? (
            <TableHead className="c-tick">
              <Checkbox
                label=""
                aria-label="Select all"
                checked={all}
                indeterminate={some > 0 && !all}
                onChange={() => onPick(all ? new Set() : new Set(rows.map((row) => row.id)))}
              />
            </TableHead>
          ) : null}
          {columns.map((column) => (
            <TableHead
              key={column.key}
              className={column.num ? "fg-td-num" : undefined}
              {...(column.still
                ? {}
                : {
                    "data-sortable": "",
                    "aria-sort": order(column.key),
                    onClick: () => press(column.key),
                  })}
            >
              <span className="fg-th">{column.label}</span>
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow
            key={row.id}
            className={picked.has(row.id) || props.open === row.id ? "fg-sel" : undefined}
            onClick={() => props.onOpen(row)}
          >
            {picks ? (
              <TableCell className="c-tick" onClick={(event) => event.stopPropagation()}>
                <Checkbox
                  label=""
                  aria-label={`Select ${row.name}`}
                  checked={picked.has(row.id)}
                  onChange={() => flip(row.id)}
                />
              </TableCell>
            ) : null}
            {columns.map((column) => (
              <TableCell key={column.key} className={column.num ? "fg-td-num" : undefined}>
                {column.cell(row)}
              </TableCell>
            ))}
          </TableRow>
        ))}
        {props.onMore ? (
          <More onMore={props.onMore} span={columns.length + (picks ? 1 : 0)} />
        ) : null}
      </TableBody>
      <TableFooter>
        <TableRow>
          {picks ? <TableCell /> : null}
          {columns.map((column, i) => (
            <TableCell key={column.key} className={column.num ? "fg-td-num" : undefined}>
              {i === 0
                ? `${some ? `${some} of ` : ""}${props.total.toLocaleString("en-US")}`
                : column.foot}
            </TableCell>
          ))}
        </TableRow>
      </TableFooter>
    </Table>
  );
}

/** Calls back each time it comes in sight. */
export function Sight({ onSight }: { onSight: () => void }) {
  const mark = useRef<HTMLSpanElement>(null);
  const latest = useRef(onSight);
  useEffect(() => {
    latest.current = onSight;
  });
  useEffect(() => {
    if (!mark.current) return;
    const watch = new IntersectionObserver((seen) => {
      if (seen.some((s) => s.isIntersecting)) latest.current();
    });
    watch.observe(mark.current);
    return () => watch.disconnect();
  }, []);
  return <span ref={mark} />;
}
const More = ({ onMore, span }: { onMore: () => void; span: number }) => (
  <TableRow>
    <TableCell colSpan={span}>
      <Sight onSight={onMore} />
    </TableCell>
  </TableRow>
);

/** A cell changed in place: the row does not open. */
export const Edit = ({ children }: { children: ReactNode }) => (
  <span
    className="c-edit"
    onClick={(event) => event.stopPropagation()}
    onKeyDown={(event) => event.stopPropagation()}
  >
    {children}
  </span>
);

/** What can be done with the rows checked, over the foot of the page. */
export function SelectionBar(props: { count: number; onClear: () => void; children: ReactNode }) {
  return (
    <div
      className={props.count ? "fg-selbar" : "fg-selbar fg-off"}
      role="toolbar"
      aria-label="Selection"
      inert={!props.count}
    >
      <span className="fg-selbar-n">{props.count} selected</span>
      <span className="c-gap" />
      {props.children}
      <IconButton icon={XIcon} label="Clear the selection" size="sm" onClick={props.onClear} />
    </div>
  );
}
