// The table of the deals: its columns and its orders.
import { Avatar } from "@stackforge/ui/avatar";

import type { Deal } from "./api.ts";
import type { useChanges } from "./changes.ts";
import { customColumns } from "./custom.tsx";
import { DayPick, OwnerPick, StagePick } from "./fields.tsx";
import { compare } from "./list-parts.tsx";
import { When } from "./parts.tsx";
import type { Crm } from "./store.tsx";
import { Edit, type Column, type Sort } from "./table.tsx";

export function sorted(rows: readonly Deal[], sort: Sort | null, crm: Crm): Deal[] {
  if (sort === null) return [...rows];
  const at = (deal: Deal): string | number | null => {
    if (sort.key === "company") return deal.company.name;
    if (sort.key === "stage") return crm.setup.stages.findIndex((s) => s.id === deal.stageId);
    if (sort.key === "value") return deal.value;
    if (sort.key === "close") return deal.closedOn ?? deal.closeOn;
    if (sort.key === "source") return deal.source;
    if (sort.key === "owner") return crm.who(deal.ownerId)?.name ?? null;
    if (sort.key === "name") return deal.name;
    const value = deal.custom[sort.key];
    return typeof value === "number" ? value : value === undefined ? null : String(value);
  };
  const way = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => way * compare(at(a), at(b)));
}

export function dealColumns(
  crm: Crm,
  change: ReturnType<typeof useChanges>,
  rows: readonly Deal[],
): Column<Deal>[] {
  const total = rows.reduce((sum, deal) => sum + deal.value, 0);
  return [
    {
      key: "name",
      label: "Deal",
      cell: (deal) => (
        <span className="fg-cell">
          <Avatar name={deal.company.name} size={20} />
          <span className="fg-cell-name">{deal.name}</span>
        </span>
      ),
    },
    {
      key: "company",
      label: "Company",
      cell: (deal) => <span className="fg-muted">{deal.company.name}</span>,
    },
    {
      key: "stage",
      label: "Stage",
      cell: (deal) => (
        <Edit>
          <StagePick
            value={deal.stageId}
            locked={!crm.can.deal(deal)}
            onChange={(id) => void change.move([deal], id)}
          />
        </Edit>
      ),
    },
    {
      key: "value",
      label: "Value",
      num: true,
      cell: (deal) => crm.money(deal.value),
      foot: <b>{crm.money(total)}</b>,
    },
    {
      key: "close",
      label: "Close",
      cell: (deal) =>
        crm.can.deal(deal) && !deal.closedOn && !deal.stalled ? (
          <Edit>
            <DayPick
              label="Expected close"
              value={deal.closeOn}
              onChange={(closeOn) => void change.editDeals([deal.id], { closeOn })}
            />
          </Edit>
        ) : (
          <When deal={deal} />
        ),
    },
    { key: "source", label: "Source", cell: (deal) => deal.source },
    {
      key: "owner",
      label: "Owner",
      cell: (deal) => (
        <Edit>
          <OwnerPick
            value={deal.ownerId}
            locked={!crm.can.deal(deal)}
            onChange={(ownerId) => void change.editDeals([deal.id], { ownerId })}
          />
        </Edit>
      ),
    },
    ...customColumns<Deal>(crm.fields.deals, crm),
  ];
}
