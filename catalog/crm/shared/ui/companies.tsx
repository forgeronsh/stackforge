// The companies, in a table read a hundred at a time.
import {
  ArrowDown01Icon,
  ImportIcon,
  ListIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from "@forgeron/icons";
import { withBase } from "@stackforge/sdk/pages";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Avatar } from "@stackforge/ui/avatar";
import { FilterButton, FilterLine } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { useState } from "react";

import type { listCompanies } from "../../modules/records/index.ts";
import { daysBetween } from "../domain/day.ts";
import { useCached, type Company } from "./api.ts";
import { useChanges } from "./changes.ts";
import { customColumns } from "./custom.tsx";
import { OwnerPick } from "./fields.tsx";
import { companyFields } from "./filter-fields.tsx";
import { agoText, dayOf, plural } from "./format.ts";
import { NoMatch, OwnerMenu, Row, Rows } from "./list-parts.tsx";
import { Page } from "./page.tsx";
import { ic, Nothing, TypeBadge, Wait, Word } from "./parts.tsx";
import { PeekPanel } from "./peek.tsx";
import { go, useCrm } from "./store.tsx";
import { Edit, RecordTable, SelectionBar, type Column, type Sort } from "./table.tsx";
import { usePeek } from "./use-peek.ts";
import { toFilters } from "./use-pages.ts";
import { usePhone } from "./use-phone.ts";
import { useViews } from "./views.tsx";

const NOBODY: ReadonlySet<string> = new Set();
export const STEP = 100;
export const MOST = 1000;
/** After this many days without a word, the date is marked. */
const QUIET = 30;
type SortKey = "name" | "type" | "city" | "lastAt";

export function CompaniesPage() {
  const crm = useCrm();
  const { can, setCreating, setup } = crm;
  const change = useChanges();
  const phone = usePhone();
  const peek = usePeek("company");
  const [picked, setPicked] = useState(NOBODY);
  const [sort, setSort] = useState<Sort | null>(null);
  const [limit, setLimit] = useState(STEP);
  const v = useViews(
    "companies",
    [
      { id: "all", name: "All", filters: {} },
      { id: "customers", name: "Customers", filters: { type: ["Customer"] } },
      { id: "prospects", name: "Prospects", filters: { type: ["Prospect"] } },
      { id: "mine", name: "Mine", filters: { owner: [setup.me.id] } },
    ],
    peek.id !== null,
  );
  const filters = toFilters(v.filters);
  const found = useCached<typeof listCompanies>("records.companies", {
    filters,
    limit,
    ...(sort ? { sort: sort.key as SortKey, dir: sort.dir } : {}),
  });
  const rows = crm.live(found.data?.rows ?? []);
  const total = found.data?.total ?? 0;
  const ids = rows.filter((c) => picked.has(c.id)).map((c) => c.id);
  const filtered = filters.length > 0;
  const more =
    !found.stale && rows.length < Math.min(total, MOST)
      ? () => setLimit((n) => Math.min(MOST, n + STEP))
      : undefined;
  const open = (company: Company) =>
    peek.open(
      company.id,
      rows.map((c) => c.id),
    );
  const filter = {
    fields: companyFields(
      crm,
      [...new Set([...(found.data?.cities ?? []), ...(v.filters["city"] ?? [])])],
      v.filters["owner"],
    ),
    value: v.filters,
    onChange: v.setFilters,
  };
  const quiet = (company: Company) =>
    company.lastAt === null || daysBetween(dayOf(company.lastAt), setup.today) >= QUIET;
  const columns: Column<Company>[] = [
    {
      key: "name",
      label: "Company",
      cell: (c) => (
        <span className="fg-cell">
          <Avatar name={c.name} size={20} />
          <span className="fg-cell-name">{c.name}</span>
        </span>
      ),
    },
    { key: "type", label: "Type", cell: (c) => <TypeBadge type={c.type} /> },
    { key: "city", label: "City", cell: (c) => c.city },
    {
      key: "lastAt",
      label: "Last exchange",
      cell: (c) => (
        <span className={quiet(c) ? "c-stall" : undefined}>{agoText(c.lastAt, setup.today)}</span>
      ),
    },
    {
      key: "open",
      label: "Open deals",
      num: true,
      still: true,
      cell: (c) => (c.open ? crm.money(c.open) : ""),
      foot: <b>{crm.money(found.data?.open ?? 0)}</b>,
    },
    {
      key: "owner",
      label: "Owner",
      still: true,
      cell: (c) => (
        <Edit>
          <OwnerPick
            value={c.ownerId}
            locked={!can.write}
            onChange={(ownerId) => void change.editCompanies([c.id], { ownerId })}
          />
        </Edit>
      ),
    },
    ...customColumns<Company>(crm.fields.companies, crm).map((c) => ({ ...c, still: true })),
  ];
  const addTo = async (listId: string) => {
    const done = await crm.act("lists.add", { listId, companyIds: ids });
    const list = crm.lists.find((l) => l.id === listId);
    if (!done || !list) return;
    const { added } = done;
    if (!added.length) return crm.say(`Already in ${list.name}`);
    crm.say(`${plural(added.length, "company", "companies")} added to ${list.name}`, () =>
      crm.act("lists.remove", { listId, companyIds: added }),
    );
  };

  const body = () => {
    if (!found.data) return <Wait error={found.error} />;
    if (!rows.length)
      return filtered ? (
        <NoMatch title="No company matches" onClear={() => v.setFilters({})} />
      ) : (
        <Nothing
          scene="tray"
          title="No company yet"
          text="Add the first one, or bring them all from a file."
          action={
            can.write ? (
              <span className="fg-bar">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setCreating({ kind: "company" })}
                >
                  New company
                </Button>
                {can.manage ? (
                  <Button size="sm" onClick={() => go("/import")}>
                    Import a file
                  </Button>
                ) : null}
              </span>
            ) : null
          }
        />
      );
    if (phone)
      return (
        <Rows onMore={more}>
          {rows.map((c) => (
            <Row
              key={c.id}
              onClick={() => open(c)}
              face={c.name}
              title={c.name}
              sub={[c.type, c.city].filter(Boolean).join(", ")}
              end={c.open ? crm.money(c.open) : ""}
              under={<span className="fg-faint">{agoText(c.lastAt, setup.today)}</span>}
            />
          ))}
        </Rows>
      );
    return (
      <RecordTable
        rows={rows}
        columns={columns}
        total={total}
        picked={picked}
        onPick={setPicked}
        onOpen={open}
        open={peek.id}
        sort={sort}
        onSort={setSort}
        onMore={more}
      />
    );
  };

  return (
    <Page
      title={<b>Companies</b>}
      view={v.views}
      panel={peek.id ? <PeekPanel kind="company" id={peek.id} peek={peek} /> : null}
      actions={
        <>
          <FilterButton {...filter} />
          {can.manage ? (
            <ActionMenu
              label="More"
              align="end"
              items={[
                { id: "import", label: "Import a file", icon: ImportIcon },
                { id: "export", label: "Export this view", icon: ArrowDown01Icon },
              ]}
              onSelect={(id) => {
                if (id === "import") return go("/import");
                const kept = encodeURIComponent(JSON.stringify(filters));
                window.location.assign(withBase(`/export/companies.csv?filters=${kept}`));
              }}
              trigger={<IconButton icon={MoreHorizontalIcon} label="More" size="sm" />}
            />
          ) : null}
          {can.write ? (
            <Button
              size="sm"
              variant="primary"
              aria-label="New company"
              onClick={() => setCreating({ kind: "company" })}
            >
              {ic(PlusIcon)}
              <Word>New company</Word>
            </Button>
          ) : null}
        </>
      }
    >
      <FilterLine {...filter} {...(v.onSave ? { onSave: v.onSave } : {})} />
      {body()}
      {can.write ? (
        <SelectionBar count={phone ? 0 : ids.length} onClear={() => setPicked(NOBODY)}>
          <OwnerMenu onPick={(id, name) => void change.give("company", ids, id, name)} />
          {crm.lists.length ? (
            <ActionMenu
              label="Add to a list"
              side="top"
              items={crm.lists.map((l) => ({ id: l.id, label: l.name, icon: ListIcon }))}
              onSelect={(id) => void addTo(id)}
              trigger={
                <Button size="sm" variant="ghost">
                  {ic(ListIcon)}Add to a list
                </Button>
              }
            />
          ) : null}
          {can.manage ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const gone = rows.filter((c) => picked.has(c.id));
                setPicked(NOBODY);
                void change.trash("company", gone);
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
