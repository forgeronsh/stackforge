import { PlusIcon } from "@forgeron/icons";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { IconButton } from "../identity";

export interface BoardColumn<T> {
  id: string;
  label: string;
  glyph?: ReactNode;
  /** In the order they are drawn. */
  items: ReadonlyArray<T>;
  /** Draws the add button of the column. */
  onAdd?: () => void;
}

export interface BoardProps<T> {
  columns: ReadonlyArray<BoardColumn<T>>;
  /** The id of an item, unique on the board. */
  idOf: (item: T) => string;
  /** The inside of a card: `fg-kb-card-top`, `fg-kb-card-t`, `fg-kb-card-meta`. */
  card: (item: T) => ReactNode;
  /** The item shown in the side panel. */
  open?: string | null;
  onOpen: (id: string) => void;
  /** A card was dropped: its column and its place among the other cards. Without it, no drag. */
  onMove?: (id: string, column: string, index: number) => void;
}

interface Drag {
  id: string;
  to: string;
  at: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  width: number;
  height: number;
  /** The pointer has moved enough: it is a drag, not a click. */
  on: boolean;
}

/** How far the pointer moves before a press becomes a drag. */
const SLACK = 5;

/** Where the card would land under the pointer. */
function landing(drag: Drag, x: number, y: number): Pick<Drag, "to" | "at"> {
  const column = document
    .elementsFromPoint(x, y)
    .map((element) => element.closest<HTMLElement>("[data-col]"))
    .find(Boolean);
  if (!column?.dataset["col"]) return { to: drag.to, at: drag.at };
  const cards = [...column.querySelectorAll<HTMLElement>("[data-card]")].filter(
    (card) => card.dataset["card"] !== drag.id,
  );
  const next = cards.findIndex((card) => {
    const box = card.getBoundingClientRect();
    return y < box.top + box.height / 2;
  });
  return { to: column.dataset["col"], at: next < 0 ? cards.length : next };
}

export function Board<T>(props: BoardProps<T>) {
  const { columns, idOf, open } = props;
  const [drag, draw] = useState<Drag | null>(null);
  // The last move may not be drawn yet when the pointer goes up: the truth is in the ref.
  const held = useRef<Drag | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const hold = (next: Drag | null) => {
    held.current = next;
    draw(next);
  };

  // The panel takes room on the right: the card it shows stays in sight.
  useEffect(() => {
    if (!open) return;
    const card = [...(root.current?.querySelectorAll<HTMLElement>("[data-card]") ?? [])].find(
      (c) => c.dataset["card"] === open,
    );
    card?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [open]);

  const move = (event: PointerEvent) => {
    const now = held.current;
    if (!now) return;
    const { clientX: x, clientY: y } = event;
    if (!now.on && (!props.onMove || Math.abs(x - now.x) + Math.abs(y - now.y) < SLACK)) return;
    hold({ ...now, ...landing(now, x, y), on: true, x, y });
  };
  const end = () => {
    const now = held.current;
    hold(null);
    if (now?.on) props.onMove?.(now.id, now.to, now.at);
    else if (now) props.onOpen(now.id);
  };
  // On the window: the card leaves its column while it moves, so it cannot hear the pointer itself.
  const act = useRef({ move, end });
  useEffect(() => {
    act.current = { move, end };
  });
  const pressed = drag !== null;
  useEffect(() => {
    if (!pressed) return;
    const onMove = (event: PointerEvent) => act.current.move(event);
    const onEnd = () => act.current.end();
    const onStop = () => hold(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onStop();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onStop);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onStop);
      window.removeEventListener("keydown", onKey);
    };
  }, [pressed]);

  const card = (item: T, column: string, index: number) => {
    const id = idOf(item);
    return (
      <div
        key={id}
        data-card={id}
        data-open={open === id ? "" : undefined}
        className="fg-kb-card"
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.target === event.currentTarget) props.onOpen(id);
        }}
        onClick={(event) => {
          // A mouse opens on release (`end`); a finger, a pen or a screen reader clicks.
          if ((event.nativeEvent as PointerEvent).pointerType !== "mouse") props.onOpen(id);
        }}
        onPointerDown={(event) => {
          if (event.button || event.pointerType !== "mouse") return;
          const box = event.currentTarget.getBoundingClientRect();
          hold({
            id,
            to: column,
            at: index,
            x: event.clientX,
            y: event.clientY,
            dx: event.clientX - box.left,
            dy: event.clientY - box.top,
            width: box.width,
            height: box.height,
            on: false,
          });
        }}
      >
        {props.card(item)}
      </div>
    );
  };

  const moving = drag?.on ? drag : null;
  const inHand = moving
    ? columns.flatMap((column) => column.items).find((item) => idOf(item) === moving.id)
    : undefined;
  return (
    <div
      ref={root}
      className="fg-kb-board"
      style={{ "--fg-kb-cols": columns.length } as CSSProperties}
    >
      {columns.map((column) => {
        const cards = column.items
          .filter((item) => idOf(item) !== moving?.id)
          .map((item, index) => card(item, column.id, index));
        if (moving?.to === column.id) {
          const slot = (
            <div
              key="slot"
              className="fg-kb-drop"
              style={{ "--dh": `${moving.height}px` } as CSSProperties}
            />
          );
          cards.splice(moving.at, 0, slot);
        }
        return (
          <section
            key={column.id}
            className="fg-kb-col"
            data-col={column.id}
            aria-label={column.label}
          >
            <div className="fg-kb-h">
              {column.glyph}
              {column.label}
              <span className="fg-kb-n">{column.items.length}</span>
              {column.onAdd ? (
                <IconButton
                  icon={PlusIcon}
                  label={`Add to ${column.label}`}
                  size="sm"
                  onClick={column.onAdd}
                />
              ) : null}
            </div>
            {cards}
          </section>
        );
      })}
      {moving && inHand ? (
        <div
          className="fg-kb-card fg-kb-ghost"
          aria-hidden
          style={{ left: moving.x - moving.dx, top: moving.y - moving.dy, width: moving.width }}
        >
          {props.card(inHand)}
        </div>
      ) : null}
    </div>
  );
}
