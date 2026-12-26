// The deals: a board by stage, or a table.
import { PlusIcon, Target01Icon } from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { DisplayButton, FilterButton, FilterLine } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { useState } from "react";

import type { listDeals } from "../../modules/records/index.ts";
import { useCached, type Deal } from "./api.ts";
import { useChanges } from "./changes.ts";
import { DealBoard } from "./deal-board.tsx";
import { dealColumns, sorted } from "./deal-columns.tsx";
import { dealFields } from "./filter-fields.tsx";
import { NoMatch, OwnerMenu, Row, Rows } from "./list-parts.tsx";
import { Page } from "./page.tsx";
import { ic, Nothing, StageMark, Wait, When, Word } from "./parts.tsx";
import { PeekPanel } from "./peek.tsx";
import { useCrm } from "./store.tsx";
import { RecordTable, SelectionBar, type Sort } from "./table.tsx";
import { usePeek } from "./use-peek.ts";
import { toFilters } from "./use-pages.ts";
import { usePhone } from "./use-phone.ts";
import { useViews } from "./views.tsx";

const NOBODY: ReadonlySet<string> = new Set();
const COLUMNS = [
  { value: "company", label: "Company" },
  { value: "stage", label: "Stage" },
  { value: "value", label: "Value" },
  { value: "close", label: "Close" },
  { value: "source", label: "Source" },
  { value: "owner", label: "Owner" },
];

export function DealsPage() {
  const crm = useCrm();
  const { setup, pages, can, setCreating } = crm;
  const change = useChanges();
  const phone = usePhone();
  const peek = usePeek("deal");
  const [picked, setPicked] = useState(NOBODY);
  const [sort, setSort] = useState<Sort | null>(null);
  const v = useViews(
    "deals",
    [
      { id: "all", name: "All", filters: {} },
      { id: "mine", name: "Mine", filters: { owner: [setup.me.id] } },
      { id: "stalled", name: "Not moving", filters: { activity: ["stalled"] } },
      { id: "month", name: "Closing this month", filters: { close: ["month"] } },
    ],
    peek.id !== null,
  );
  const deals = useCached<typeof listDeals>("records.deals", { filters: toFilters(v.filters) });
  const rows = sorted(crm.live(deals.data?.rows ?? []), sort, crm);
  const fields = dealFields(crm, v.filters["owner"]);
  const chosen = rows.filter((deal) => picked.has(deal.id));
  const filtered = Object.keys(v.filters).length > 0;
  const extra = crm.fields.deals;
  const marks = [...COLUMNS, ...extra.map((f) => ({ value: f.id, label: f.label }))];
  const open = (deal: Deal) =>
    peek.open(
      deal.id,
      rows.map((d) => d.id),
    );
  const filter = { fields, value: v.filters, onChange: v.setFilters };
  const table = pages.layout === "list";

  const body = () => {
    if (!deals.data) return <Wait error={deals.error} />;
    if (!rows.length)
      return filtered ? (
        <NoMatch title="No deal matches" onClear={() => v.setFilters({})} />
      ) : (
        <Nothing
          scene="tray"
          title="No deal yet"
          text="A deal is something a company may buy: follow it from the first call to the signature."
          action={
            can.write ? (
              <Button size="sm" variant="primary" onClick={() => setCreating({ kind: "deal" })}>
                New deal
              </Button>
            ) : null
          }
        />
      );
    if (!table) return <DealBoard rows={rows} peek={peek} />;
    if (phone)
      return (
        <Rows>
          {rows.map((deal) => (
            <Row
              key={deal.id}
              onClick={() => open(deal)}
              face={deal.company.name}
              title={deal.name}
              sub={deal.company.name}
              end={crm.money(deal.value)}
              under={<When deal={deal} />}
            />
          ))}
        </Rows>
      );
    return (
      <RecordTable
        rows={rows}
        total={rows.length}
        columns={dealColumns(crm, change, rows).filter((c) => !pages.hidden.includes(c.key))}
        picked={picked}
        onPick={setPicked}
        onOpen={open}
        open={peek.id}
        sort={sort}
        onSort={setSort}
      />
    );
  };

  return (
    <Page
      title={<b>Deals</b>}
      view={v.views}
      panel={peek.id ? <PeekPanel kind="deal" id={peek.id} peek={peek} /> : null}
      actions={
        <>
          <FilterButton {...filter} />
          <DisplayButton
            board
            closedLabel={null}
            value={{
              layout: pages.layout,
              group: "",
              order: "",
              closed: true,
              marks: marks.map((m) => m.value).filter((m) => !pages.hidden.includes(m)),
            }}
            {...(table && !phone ? { marks } : {})}
            onChange={({ layout, marks: shown }) =>
              pages.setDisplay(
                layout,
                table ? marks.map((m) => m.value).filter((m) => !shown.includes(m)) : pages.hidden,
              )
            }
          />
          {can.write ? (
            <Button
              size="sm"
              variant="primary"
              aria-label="New deal"
              onClick={() => setCreating({ kind: "deal" })}
            >
              {ic(PlusIcon)}
              <Word>New deal</Word>
            </Button>
          ) : null}
        </>
      }
    >
      <FilterLine {...filter} {...(v.onSave ? { onSave: v.onSave } : {})} />
      {body()}
      {deals.data?.more ? (
        <p className="c-more fg-faint">
          Only the first 1,000 deals are shown: filter them to see others.
        </p>
      ) : null}
      {can.write ? (
        <SelectionBar count={table && !phone ? chosen.length : 0} onClear={() => setPicked(NOBODY)}>
          <ActionMenu
            label="Stage"
            side="top"
            items={setup.stages.map((stage) => ({
              id: stage.id,
              label: stage.name,
              glyph: <StageMark stage={stage} />,
            }))}
            onSelect={(id) => void change.move(chosen, id)}
            trigger={
              <Button size="sm" variant="ghost">
                {ic(Target01Icon)}Stage
              </Button>
            }
          />
          <OwnerMenu
            onPick={(id, name) =>
              void change.give(
                "deal",
                chosen.map((d) => d.id),
                id,
                name,
              )
            }
          />
          {can.manage ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setPicked(NOBODY);
                void change.trash("deal", chosen);
              }}
            >
              Delete
            </Button>
          ) : null}
        </SelectionBar>
      ) : null}
    </Page>
  );
}
