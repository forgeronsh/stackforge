import { useEffect, useState, type HTMLAttributes, type RefObject } from "react";
import { cx } from "./cx";

export interface OutlineHeading {
  /** The id of the heading in the page: the rail links to `#id`. */
  id: string;
  label: string;
  /** 1 for a section, 2 for a part of it. */
  level?: 1 | 2;
}

export interface OutlineRailProps extends Omit<
  HTMLAttributes<HTMLElement>,
  "className" | "onSelect"
> {
  headings: ReadonlyArray<OutlineHeading>;
  /** The heading being read; `useReadingHeading` follows the scroll for it. */
  active?: string;
  /** Called with the id of the heading chosen. Without it, the heading scrolls into view. */
  onSelect?: (id: string) => void;
  className?: string;
}

/**
 * The table of contents of a long page, kept in its margin: a short dash per heading, the one
 * being read in ink. Pointed at or focused, the dashes open into the list of headings.
 */
export function OutlineRail({
  headings,
  active,
  onSelect,
  className,
  "aria-label": label = "On this page",
  ...rest
}: OutlineRailProps) {
  const go = (id: string) => {
    if (onSelect) onSelect(id);
    else document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <nav
      data-slot="outline-rail"
      aria-label={label}
      {...rest}
      className={cx("fg-outline", className)}
    >
      <span className="fg-outline-dashes" aria-hidden="true">
        {headings.map((h) => (
          <i key={h.id} data-level={h.level ?? 1} data-on={h.id === active || undefined} />
        ))}
      </span>
      <span className="fg-outline-list">
        {headings.map((h) => (
          <a
            key={h.id}
            href={`#${h.id}`}
            data-level={h.level ?? 1}
            aria-current={h.id === active ? "location" : undefined}
            onClick={(e) => {
              e.preventDefault();
              go(h.id);
            }}
          >
            {h.label}
          </a>
        ))}
      </span>
    </nav>
  );
}

/**
 * The id of the heading being read in a scrolling container: the last of `ids` whose top has
 * passed `offset` pixels below the container's top.
 */
export function useReadingHeading(
  ids: ReadonlyArray<string>,
  root: RefObject<HTMLElement | null>,
  offset = 96,
): string | undefined {
  const [on, setOn] = useState(ids[0]);
  const key = ids.join(" ");
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    // The ids are read back from `key`, so that a list rebuilt on each render keeps the effect.
    const list = key.split(" ");
    const follow = () => {
      const top = el.getBoundingClientRect().top + offset;
      let cur = list[0];
      for (const id of list) {
        const h = document.getElementById(id);
        if (h && h.getBoundingClientRect().top <= top) cur = id;
      }
      setOn(cur);
    };
    follow();
    el.addEventListener("scroll", follow, { passive: true });
    return () => el.removeEventListener("scroll", follow);
  }, [key, root, offset]);
  return on;
}
