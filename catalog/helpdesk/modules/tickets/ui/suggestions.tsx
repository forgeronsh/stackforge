// The list that opens over the box while a name is typed: a saved reply after /, a person after @.
import type { KeyboardEvent, ReactNode } from "react";
import { useState } from "react";

export interface Suggestion {
  id: string;
  label: string;
  hint?: string;
  mark?: ReactNode;
}

interface Props {
  label: string;
  items: readonly Suggestion[];
  empty: string;
  cursor: number;
  onCursor: (at: number) => void;
  onPick: (item: Suggestion) => void;
}

export function Suggestions({ label, items, empty, cursor, onCursor, onPick }: Props) {
  return (
    <div className="hd-replies" role="listbox" aria-label={label}>
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={i === cursor}
          onMouseMove={() => onCursor(i)}
          // The box keeps the focus: the person goes on typing.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(item)}
        >
          {item.mark}
          <span className="hd-cut">{item.label}</span>
          <span className="fg-faint">{item.hint}</span>
        </button>
      ))}
      {items.length ? null : <p className="fg-faint">{empty}</p>}
    </div>
  );
}

/** The arrows and Enter in the box move in the list and choose from it. */
export function useCursor() {
  const [cursor, setCursor] = useState(0);
  const onKey = (
    event: KeyboardEvent,
    items: readonly Suggestion[],
    pick: (item: Suggestion) => void,
  ): boolean => {
    if (!items.length) return false;
    const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const item = items[cursor];
    if (by) setCursor((cursor + by + items.length) % items.length);
    else if ((event.key === "Enter" || event.key === "Tab") && item) pick(item);
    else return false;
    event.preventDefault();
    return true;
  };
  return { cursor, setCursor, onKey };
}
