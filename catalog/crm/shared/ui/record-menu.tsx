// The menu of a record: lost, an issue in Tasks, in which lists, deleted.
import { CheckListIcon, Delete02Icon, ListIcon, MoreHorizontalIcon, XIcon } from "@forgeron/icons";
import { ActionMenu, type ActionMenuEntry } from "@stackforge/ui/action-menu";
import { IconButton } from "@stackforge/ui/identity";
import { useState } from "react";

import type { getLists } from "../../modules/lists/index.ts";
import { useCached } from "./api.ts";
import { useChanges } from "./changes.ts";
import { NewIssue, useIssues } from "./issues.tsx";
import { kindOf, nameOf, useLocked, type Rec } from "./record-parts.tsx";
import { useCrm } from "./store.tsx";

export function RecordMenu({ on, data, onGone }: Rec & { onGone?: () => void }) {
  const { can, lists, stage, setup, act, say } = useCrm();
  const { move, trash, trashHere } = useChanges();
  const { deal, company } = data;
  const kind = kindOf(data);
  const locked = useLocked(data);
  const { teams } = useIssues(on);
  const [filing, setFiling] = useState(false);
  const held = useCached<typeof getLists>(
    "lists.all",
    kind === "company" ? { companyId: company.id } : {},
  );
  const inside = held.data?.in ?? [];
  const lost = setup.stages.find((s) => s.end === "lost");
  const items: ActionMenuEntry[] = [
    ...(deal && !locked && stage(deal.stageId)?.end === null
      ? [{ id: "lost", label: "Mark as lost", icon: XIcon }]
      : []),
    ...(teams.length
      ? [{ id: "issue", label: "Create an issue in Tasks", icon: CheckListIcon }]
      : []),
    ...(kind === "company" && can.write && lists.length
      ? [
          {
            id: "lists",
            label: "Lists",
            icon: ListIcon,
            items: lists.map((l) => ({
              id: `list:${l.id}`,
              label: l.name,
              checked: inside.includes(l.id),
            })),
          },
        ]
      : []),
  ];
  if (can.manage) {
    if (items.length) items.push({ separator: true });
    items.push({ id: "delete", label: "Delete", icon: Delete02Icon, danger: true });
  }
  if (!items.length) return null;
  const inList = async (listId: string) => {
    const name = lists.find((l) => l.id === listId)?.name ?? "the list";
    const input = { listId, companyIds: [company.id] };
    if (!inside.includes(listId)) {
      const done = await act("lists.add", input);
      if (done) say(`Added to ${name}`, () => act("lists.remove", input));
      return;
    }
    const done = await act("lists.remove", input);
    if (done)
      say(`Removed from ${name}`, () => act("lists.remove", { listId, restore: done.rowIds }));
  };
  const record = { id: (deal ?? data.person ?? company).id, name: nameOf(data) };
  return (
    <>
      <ActionMenu
        label="More"
        align="end"
        items={items}
        trigger={<IconButton icon={MoreHorizontalIcon} label="More" size="sm" />}
        onSelect={(id) => {
          if (id === "issue") setFiling(true);
          else if (id === "lost" && deal && lost) void move([deal], lost.id);
          else if (id.startsWith("list:")) void inList(id.slice(5));
          else if (id === "delete" && onGone) {
            onGone();
            void trash(kind, [record]);
          } else if (id === "delete") void trashHere(kind, record);
        }}
      />
      {filing ? <NewIssue on={on} teams={teams} onClose={() => setFiling(false)} /> : null}
    </>
  );
}
