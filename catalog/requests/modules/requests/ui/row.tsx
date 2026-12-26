// A request in a list: its name, where it stands, the time left, the amount.
import { withBase } from "@stackforge/sdk/pages";
import { ListRow } from "@stackforge/ui/blocks/app-view";

import { euro, waitingOn } from "../../../shared/flow/flow.ts";
import { Face, usePeople } from "../../../shared/ui/app.tsx";
import { Pips, StatusBadge, TimeLeft, TypeMark } from "../../../shared/ui/flow-view.tsx";
import type { Listed } from "./walk.tsx";

export const OVER: ReadonlyArray<Listed["status"]> = ["approved", "declined", "withdrawn"];

/** Where an open request stands, in a few words. */
export function whereOf(r: Listed, first: (id: string) => string): string {
  if (r.status === "draft") return "Not sent yet";
  if (r.status === "sent-back")
    return r.backById ? `${first(r.backById)} asks for a change` : "Needs a change";
  const who = waitingOn(r.steps).map(first);
  const names = who.length > 2 ? `${who.length} people` : who.join(" or ");
  if (r.status !== "doing") return `Waiting for ${names}`;
  const task = r.steps.flatMap((s) => s.lanes).find((l) => l.state === "current");
  return task ? `${task.title}: ${names}` : "Approved, being done";
}

interface RowProps {
  request: Listed;
  open: boolean;
  /** Shows who asked. */
  by?: boolean;
  onOpen: () => void;
}
export function Row({ request: r, open, by, onOpen }: RowProps) {
  const { first } = usePeople();
  // Where a new tab opens it; a plain click shows it beside the list.
  const href = r.status === "draft" ? `/new/${r.typeId}?from=${r.id}` : `/r/${r.id}`;
  const over = OVER.includes(r.status);
  const where = whereOf(r, first);
  return (
    <ListRow
      title={r.title}
      href={withBase(href)}
      start={<TypeMark icon={r.icon} />}
      open={open}
      onOpen={onOpen}
    >
      <span className="rq-where" title={over ? undefined : where}>
        {over ? <StatusBadge status={r.status} /> : where}
      </span>
      <span className="rq-c1">{!over && r.steps.length > 0 ? <Pips steps={r.steps} /> : null}</span>
      <span className="rq-c2">
        <TimeLeft status={r.status} dueAt={r.dueAt} />
      </span>
      <span className="rq-num rq-amount">{r.amount === null ? "" : euro(r.amount)}</span>
      {by ? <Face id={r.byId} title /> : null}
    </ListRow>
  );
}
