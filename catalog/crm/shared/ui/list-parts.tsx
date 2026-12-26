// What the three lists share: the rows of a phone, the menus of a selection.
import { UserIcon } from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import type { ReactNode } from "react";

import { Face, ic, Nothing } from "./parts.tsx";
import { useCrm } from "./store.tsx";
import { Sight } from "./table.tsx";

/** A record on a phone: two lines, and a figure at the end. */
export function Row(props: {
  onClick: () => void;
  face: string;
  title: string;
  sub: string;
  end?: ReactNode;
  under?: ReactNode;
}) {
  return (
    <button type="button" className="c-row" onClick={props.onClick}>
      <Avatar name={props.face} size={32} />
      <span className="c-row-m">
        <b>{props.title}</b>
        <span className="fg-faint">{props.sub}</span>
      </span>
      <span className="c-row-e">
        <b>{props.end}</b>
        {props.under}
      </span>
    </button>
  );
}
export const Rows = (props: { children: ReactNode; onMore?: (() => void) | undefined }) => (
  <div className="c-rows">
    {props.children}
    {props.onMore ? <Sight onSight={props.onMore} /> : null}
  </div>
);

export function OwnerMenu({ onPick }: { onPick: (id: string, name: string) => void }) {
  const { team } = useCrm();
  return (
    <ActionMenu
      label="Owner"
      side="top"
      items={team.map(({ id, name }) => ({ id, label: name, glyph: <Face id={id} size={16} /> }))}
      onSelect={(id) => onPick(id, team.find((p) => p.id === id)?.name ?? "")}
      trigger={
        <Button size="sm" variant="ghost">
          {ic(UserIcon)}Owner
        </Button>
      }
    />
  );
}

/** A list whose filters leave nothing. */
export const NoMatch = (props: { title: string; onClear: () => void }) => (
  <Nothing
    title={props.title}
    text="Remove a filter to see more."
    action={
      <Button size="sm" onClick={props.onClear}>
        Clear the filters
      </Button>
    }
  />
);

/** `a "b" 10`, whatever the case; what is empty comes last. */
export function compare(a: string | number | null, b: string | number | null): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}
