// One line of the menu, and what the person keeps unfolded in it.
import { ArrowRight01Icon, type IconDefinition } from "@forgeron/icons";
import { Link } from "@stackforge/sdk/pages";
import { Icon } from "@stackforge/ui/icon";
import { Count } from "@stackforge/ui/trame-marks";
import { useState, type DragEvent, type ReactNode } from "react";

const KEPT = "forgeron.knowledge.open";

/** What is unfolded stays so, from one screen and one day to the next. */
export function useOpen() {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(KEPT) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const change = (edit: (next: Set<string>) => void) =>
    setOpen((before) => {
      const next = new Set(before);
      edit(next);
      try {
        localStorage.setItem(KEPT, JSON.stringify([...next]));
      } catch {
        // A browser that keeps nothing: folded again next time.
      }
      return next;
    });
  return {
    has: (id: string) => open.has(id),
    flip: (id: string) => change((set) => void (set.delete(id) || set.add(id))),
    show: (ids: readonly string[]) => {
      if (ids.some((id) => !open.has(id))) change((set) => ids.forEach((id) => set.add(id)));
    },
  };
}

interface RowProps {
  to: string;
  label: string;
  icon?: IconDefinition;
  count?: number;
  /** The place shown on the right; a favorite also in the tree is not marked twice. */
  on?: boolean;
  twist?: { open: boolean; flip: () => void };
  depth?: number;
  end?: ReactNode;
  drag?: {
    start: (event: DragEvent) => void;
    over: (event: DragEvent) => void;
    drop: (event: DragEvent) => void;
    end: () => void;
    mark: "into" | "before" | undefined;
  };
}

export function Row({ to, label, icon, count, on, twist, depth = 0, end, drag }: RowProps) {
  return (
    <div
      className="k-nav"
      data-on={on || undefined}
      data-drop={drag?.mark}
      data-leaf={!icon || undefined}
      style={{ paddingLeft: depth * 14 }}
      {...(drag
        ? {
            draggable: true,
            onDragStart: drag.start,
            onDragOver: drag.over,
            onDrop: drag.drop,
            onDragEnd: drag.end,
          }
        : {})}
    >
      {twist ? (
        <button
          type="button"
          className="k-twist"
          aria-expanded={twist.open}
          aria-label={`${twist.open ? "Fold" : "Unfold"} ${label}`}
          onClick={twist.flip}
        >
          <Icon icon={ArrowRight01Icon} size={12} variant="mono" />
        </button>
      ) : null}
      <Link
        to={to}
        className={on ? "fg-nav-i fg-on" : "fg-nav-i"}
        {...(on ? { "aria-current": "page" as const } : {})}
      >
        {icon ? <Icon icon={icon} size={12} variant="mono" /> : null}
        <span className="fg-ws-nav-t">{label}</span>
        {count ? <Count value={count} tone="ink" /> : null}
      </Link>
      {end ? <span className="k-nav-e">{end}</span> : null}
    </div>
  );
}
