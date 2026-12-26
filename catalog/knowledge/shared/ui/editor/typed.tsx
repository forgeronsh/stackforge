// The menus typed in the text: `/` for a block, `@` for a person or a page.
import { Doc01Icon, type IconDefinition } from "@forgeron/icons";
import { query } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Icon } from "@stackforge/ui/icon";
import { Extension, type Editor, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";

import type { searchPeople } from "../../../modules/people/index.ts";
import { keepNames, type PersonName } from "../names.tsx";

export interface Item {
  group: string;
  label: string;
  icon?: IconDefinition;
  glyph?: ReactNode;
  hint?: string;
  words?: string;
  run: (editor: Editor, range: Range) => void;
}
interface Menu {
  items: Item[];
  at: number;
  rect: DOMRect | null;
  pick: (item: Item) => void;
}

// One menu for the whole screen: only one text has the cursor.
let menu: Menu | null = null;
const listeners = new Set<() => void>();
const setMenu = (next: Menu | null) => {
  menu = next;
  for (const listener of listeners) listener();
};
const useMenu = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => menu,
  );

/** The pages the `@` menu offers: the editor keeps it up to date. */
export const book: { pages: readonly { id: string; title: string }[] } = { pages: [] };

const lastPeople = new Map<string, PersonName[]>();
export async function peopleNamed(text: string): Promise<PersonName[]> {
  const kept = lastPeople.get(text);
  if (kept) return kept;
  try {
    const found = keepNames(await query<typeof searchPeople>("people.search", { text }));
    lastPeople.set(text, found);
    return found;
  } catch {
    return [];
  }
}

const refTo = (kind: "person" | "page", id: string, label: string, more: Partial<Item>): Item => ({
  group: kind === "person" ? "People" : "Pages",
  label,
  ...more,
  run: (editor, range) =>
    void editor
      .chain()
      .focus()
      .insertContentAt(range, [
        { type: "ref", attrs: { kind, id, label } },
        { type: "text", text: " " },
      ])
      .run(),
});

export async function refsFor(text: string): Promise<Item[]> {
  const people = await peopleNamed(text);
  const wanted = text.toLowerCase();
  const pages = book.pages.filter((p) => p.title && p.title.toLowerCase().includes(wanted));
  const most = text ? 6 : 4;
  return [
    ...people
      .slice(0, most)
      .map((p) => refTo("person", p.id, p.name, { glyph: <Avatar name={p.name} size={20} /> })),
    ...pages.slice(0, most).map((p) => refTo("page", p.id, p.title, { icon: Doc01Icon })),
  ];
}

export const typed = (char: string, find: (text: string) => Item[] | Promise<Item[]>) =>
  Extension.create({
    name: `typed${char}`,
    addProseMirrorPlugins() {
      return [
        Suggestion<Item, Item>({
          editor: this.editor,
          char,
          pluginKey: new PluginKey(`typed${char}`),
          items: ({ query: text }) => find(text),
          command: ({ editor, range, props }) => props.run(editor, range),
          render: () => {
            const show = (props: {
              items: Item[];
              command: (item: Item) => void;
              clientRect?: (() => DOMRect | null) | null;
            }) =>
              setMenu({
                items: props.items,
                at: 0,
                rect: props.clientRect?.() ?? null,
                pick: props.command,
              });
            return {
              onStart: show,
              onUpdate: show,
              onExit: () => setMenu(null),
              onKeyDown: ({ event }) => {
                if (!menu) return false;
                const { items, at, pick } = menu;
                if (event.key === "Escape") setMenu(null);
                else if (items.length === 0) return false;
                else if (event.key === "ArrowDown")
                  setMenu({ ...menu, at: (at + 1) % items.length });
                else if (event.key === "ArrowUp")
                  setMenu({ ...menu, at: (at + items.length - 1) % items.length });
                else if (event.key === "Enter" || event.key === "Tab") pick(items[at]!);
                else return false;
                return true;
              },
            };
          },
        }),
      ];
    },
  });

export function TypedMenu() {
  const shown = useMenu();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector(".fg-on")?.scrollIntoView({ block: "nearest" });
  }, [shown?.at]);
  if (!shown?.rect || shown.items.length === 0) return null;
  const { rect, items, at, pick } = shown;
  const height = Math.min(320, items.length * 30 + 60);
  const above = rect.bottom + height + 8 > window.innerHeight && rect.top > height;
  return (
    <div
      ref={box}
      className="k-typed"
      role="listbox"
      aria-label="Insert"
      style={{
        left: Math.max(8, Math.min(rect.left - 8, window.innerWidth - 276)),
        ...(above ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
      }}
    >
      {items.map((item, n) => (
        <div key={`${item.group} ${item.label} ${n}`}>
          {items[n - 1]?.group === item.group ? null : (
            <div className="k-typed-g">{item.group}</div>
          )}
          <button
            type="button"
            role="option"
            aria-selected={n === at}
            className={n === at ? "fg-fmenu-i fg-on" : "fg-fmenu-i"}
            onMouseDown={(event) => {
              event.preventDefault();
              pick(item);
            }}
          >
            {item.glyph ?? (item.icon ? <Icon icon={item.icon} size={12} variant="mono" /> : null)}
            <span className="k-cut">{item.label}</span>
            <span className="k-hint">{item.hint}</span>
          </button>
        </div>
      ))}
    </div>
  );
}
