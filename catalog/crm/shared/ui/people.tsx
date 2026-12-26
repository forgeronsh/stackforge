// The people of the companies.
import { PlusIcon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { FilterButton, FilterLine } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { useState } from "react";

import type { listPeople } from "../../modules/records/index.ts";
import { useCached, type Person } from "./api.ts";
import { useChanges } from "./changes.ts";
import { MOST, STEP } from "./companies.tsx";
import { customColumns } from "./custom.tsx";
import { peopleFields } from "./filter-fields.tsx";
import { agoText } from "./format.ts";
import { NoMatch, Row, Rows } from "./list-parts.tsx";
import { Page } from "./page.tsx";
import { Go, ic, Nothing, Wait, Word } from "./parts.tsx";
import { PeekPanel } from "./peek.tsx";
import { useCrm } from "./store.tsx";
import { RecordTable, SelectionBar, type Column, type Sort } from "./table.tsx";
import { usePeek } from "./use-peek.ts";
import { toFilters } from "./use-pages.ts";
import { usePhone } from "./use-phone.ts";
import { useViews } from "./views.tsx";

const NOBODY: ReadonlySet<string> = new Set();
type SortKey = "name" | "role" | "email" | "lastAt";

export function PeoplePage() {
  const crm = useCrm();
  const { can, setCreating, setup } = crm;
  const { trash } = useChanges();
  const phone = usePhone();
  const peek = usePeek("person");
  const [picked, setPicked] = useState(NOBODY);
  const [sort, setSort] = useState<Sort | null>(null);
  const [limit, setLimit] = useState(STEP);
  const v = useViews(
    "people",
    [
      { id: "all", name: "All", filters: {} },
      { id: "decides", name: "Who decides", filters: { decides: ["yes"] } },
    ],
    peek.id !== null,
  );
  const filters = toFilters(v.filters);
  const found = useCached<typeof listPeople>("records.people", {
    filters,
    limit,
    ...(sort ? { sort: sort.key as SortKey, dir: sort.dir } : {}),
  });
  const rows = crm.live(found.data?.rows ?? []);
  const total = found.data?.total ?? 0;
  const chosen = rows.filter((p) => picked.has(p.id));
  const more =
    !found.stale && rows.length < Math.min(total, MOST)
      ? () => setLimit((n) => Math.min(MOST, n + STEP))
      : undefined;
  const open = (person: Person) =>
    peek.open(
      person.id,
      rows.map((p) => p.id),
    );
  const filter = {
    fields: peopleFields(found.data?.companies ?? []),
    value: v.filters,
    onChange: v.setFilters,
  };
  const columns: Column<Person>[] = [
    {
      key: "name",
      label: "Name",
      cell: (p) => (
        <span className="fg-cell">
          <Avatar name={p.name} size={20} />
          <span className="fg-cell-name">{p.name}</span>
        </span>
      ),
    },
    {
      key: "company",
      label: "Company",
      still: true,
      cell: (p) => <Go to={`/companies/${p.company.id}`}>{p.company.name}</Go>,
    },
    { key: "role", label: "Job title", cell: (p) => p.role },
    { key: "email", label: "Email", cell: (p) => <span className="fg-muted">{p.email}</span> },
    { key: "lastAt", label: "Last exchange", cell: (p) => agoText(p.lastAt, setup.today) },
    ...customColumns<Person>(crm.fields.people, crm).map((c) => ({ ...c, still: true })),
  ];
  const add = (
    <Button
      size="sm"
      variant="primary"
      aria-label="New person"
      onClick={() => setCreating({ kind: "person" })}
    >
      {ic(PlusIcon)}
      <Word>New person</Word>
    </Button>
  );

  const body = () => {
    if (!found.data) return <Wait error={found.error} />;
    if (!rows.length)
      return filters.length ? (
        <NoMatch title="Nobody matches" onClear={() => v.setFilters({})} />
      ) : (
        <Nothing
          scene="tray"
          title="Nobody yet"
          text="Add the people you talk to, with the company they work for."
          action={can.write ? add : null}
        />
      );
    if (phone)
      return (
        <Rows onMore={more}>
          {rows.map((p) => (
            <Row
              key={p.id}
              onClick={() => open(p)}
              face={p.name}
              title={p.name}
              sub={[p.role, p.company.name].filter(Boolean).join(", ")}
              under={<span className="fg-faint">{agoText(p.lastAt, setup.today)}</span>}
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
      title={<b>People</b>}
      view={v.views}
      panel={peek.id ? <PeekPanel kind="person" id={peek.id} peek={peek} /> : null}
      actions={
        <>
          <FilterButton {...filter} />
          {can.write ? add : null}
        </>
      }
    >
      <FilterLine {...filter} {...(v.onSave ? { onSave: v.onSave } : {})} />
      {body()}
      {can.manage ? (
        <SelectionBar count={phone ? 0 : chosen.length} onClear={() => setPicked(NOBODY)}>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setPicked(NOBODY);
              void trash("person", chosen);
            }}
          >
            Delete
          </Button>
        </SelectionBar>
      ) : null}
    </Page>
  );
}
