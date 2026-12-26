// The list on screen as a CSV file, for a spreadsheet.
import { statusName } from "../../../shared/ui/flow-view.tsx";
import type { Listed } from "./walk.tsx";

/** A cell that starts like a formula would run in a spreadsheet: it is kept as text. */
function cell(value: string | number | null): string {
  if (typeof value === "number") return String(value);
  const text = (value ?? "").replace(/^(?=[=+\-@\t\r])/, "'");
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(rows: readonly Listed[], name: (id: string) => string): string {
  const lines = rows.map((r) => [
    r.num,
    r.typeName,
    r.title,
    name(r.byId),
    statusName(r.status),
    r.amount,
    r.days,
    r.sentAt?.slice(0, 10) ?? null,
    r.closedAt?.slice(0, 10) ?? null,
    r.waitingIds.map(name).join(", "),
  ]);
  const head = [
    "Number",
    "Type",
    "Title",
    "Asked by",
    "Status",
    "Amount (EUR)",
    "Days",
    "Sent",
    "Closed",
    "Waiting for",
  ];
  return [head, ...lines].map((line) => line.map(cell).join(",")).join("\r\n");
}

export function save(filename: string, text: string): void {
  // The mark at the start tells a spreadsheet that the accents are in UTF-8.
  const url = URL.createObjectURL(new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
