import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export type LogLevel = "info" | "warn" | "error";

export interface LogLine {
  /** When the line was written, as shown: "14:02:11.204". */
  time?: string;
  level?: LogLevel;
  text: string;
}

export interface LogViewProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "className" | "children"
> {
  lines: ReadonlyArray<LogLine>;
  /** The number of the first line, so that a part of a longer log keeps its numbers. */
  start?: number;
  /** Words to mark in each line, case ignored. */
  query?: string;
  /** Said when there is no line to show. */
  empty?: ReactNode;
  className?: string;
}

/**
 * The output of a run: numbered lines in mono, the time beside each, warnings and errors on a
 * washed ground with a mark in the gutter. What a search finds is marked in the line.
 */
export function LogView({
  lines,
  start = 1,
  query,
  empty = "No line.",
  className,
  ...rest
}: LogViewProps) {
  return (
    <div data-slot="log-view" role="log" {...rest} className={cx("fg-log", className)}>
      {lines.length === 0 ? <p className="fg-log-empty">{empty}</p> : null}
      {lines.map((line, i) => (
        <div key={i} className="fg-log-line" data-level={line.level ?? "info"}>
          <span className="fg-log-n" aria-hidden="true">
            {start + i}
          </span>
          {line.time ? <span className="fg-log-t">{line.time}</span> : null}
          <span className="fg-log-x">
            {line.level === "warn" || line.level === "error" ? (
              <span className="fg-sr">{line.level === "warn" ? "Warning: " : "Error: "}</span>
            ) : null}
            {highlight(line.text, query)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** The text cut around each match of `query`, the matches in `<mark>`. */
function highlight(text: string, query?: string): ReactNode {
  const q = query?.trim().toLowerCase();
  if (!q) return text;
  const low = text.toLowerCase();
  const parts: ReactNode[] = [];
  let at = 0;
  for (let i = low.indexOf(q); i !== -1; i = low.indexOf(q, at)) {
    if (i > at) parts.push(text.slice(at, i));
    parts.push(<mark key={i}>{text.slice(i, i + q.length)}</mark>);
    at = i + q.length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}
