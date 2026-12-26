// A list of companies, on a board with its own steps.
import { Delete02Icon, Edit02Icon, MoreHorizontalIcon, PlusIcon } from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Avatar } from "@stackforge/ui/avatar";
import { Board } from "@stackforge/ui/blocks/board";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import type { ResultOf } from "@stackforge/sdk/pages";
import { useState } from "react";

import type { getList } from "../../modules/lists/index.ts";
import { useCached, type CompanyList } from "./api.ts";
import { CompanyFinder, type NamedCompany } from "./company-pick.tsx";
import { EditList } from "./edit-list.tsx";
import { Inline } from "./fields.tsx";
import { Page } from "./page.tsx";
import { Face, ic, Nothing, Wait, Word } from "./parts.tsx";
import { PeekPanel } from "./peek.tsx";
import { go, useCrm } from "./store.tsx";
import { usePeek } from "./use-peek.ts";

type Row = NonNullable<ResultOf<typeof getList>>["rows"][number];

export function ListPage({ id }: { id: string }) {
  const { act, say, can, live } = useCrm();
  const peek = usePeek("company");
  const [editing, setEditing] = useState(false);
  const found = useCached<typeof getList>("lists.get", { listId: id });
  const data = found.data === null ? null : found.data?.list.id === id ? found.data : undefined;
  if (!data)
    return (
      <Page title={<b>List</b>}>
        {data === null && !found.stale ? (
          <Nothing
            scene="lost"
            title="This list is gone"
            text="It was deleted. Its companies are still in the CRM."
            action={
              <Button size="sm" onClick={() => go("/companies")}>
                See the companies
              </Button>
            }
          />
        ) : (
          <Wait error={found.error} />
        )}
      </Page>
    );
  const { list } = data;
  const rows = live(data.rows);
  const inStep = (stepId: string) => rows.filter((row) => row.stepId === stepId);
  const add = async (company: NamedCompany) => {
    const input = { listId: id, companyIds: [company.id] };
    if (await act("lists.add", input))
      say(`${company.name} added`, () => act("lists.remove", input));
  };
  const trash = async () => {
    go("/companies");
    if (await act("lists.trash", { listId: id }))
      say(`${list.name} moved to the trash`, () =>
        act("lists.trash", { listId: id, trashed: false }),
      );
  };
  const move = (rowId: string, stepId: string, index: number) => {
    const before = inStep(stepId).filter((row) => row.id !== rowId)[index]?.id ?? null;
    void act(
      "lists.move",
      { rowId, stepId, beforeId: before },
      { ids: [rowId], set: { stepId }, before },
    );
  };
  const open = rows.find((row) => row.companyId === peek.id);
  const finder = (
    <CompanyFinder
      align="end"
      without={new Set(rows.map((row) => row.companyId))}
      onPick={(company) => void add(company)}
      trigger={
        <Button size="sm" variant="primary" aria-label="Add a company">
          {ic(PlusIcon)}
          <Word>Add a company</Word>
        </Button>
      }
    />
  );
  return (
    <Page
      title={<b>{list.name}</b>}
      panel={
        peek.id ? (
          <PeekPanel
            kind="company"
            id={peek.id}
            peek={peek}
            note={open ? <InList row={open} list={list} onGone={peek.close} /> : null}
          />
        ) : null
      }
      actions={
        can.write ? (
          <>
            <ActionMenu
              label="More"
              align="end"
              items={[
                { id: "edit", label: "Edit the list", icon: Edit02Icon },
                { separator: true },
                { id: "delete", label: "Delete", icon: Delete02Icon, danger: true },
              ]}
              onSelect={(action) => (action === "edit" ? setEditing(true) : void trash())}
              trigger={<IconButton icon={MoreHorizontalIcon} label="More" size="sm" />}
            />
            {finder}
          </>
        ) : null
      }
    >
      {rows.length ? (
        <div className="c-board">
          <Board<Row>
            idOf={(row) => row.id}
            open={open?.id ?? null}
            onOpen={(rowId) => {
              const row = rows.find((r) => r.id === rowId);
              const ids = list.steps.flatMap((s) => inStep(s.id).map((r) => r.companyId));
              if (row) peek.open(row.companyId, ids);
            }}
            {...(can.write ? { onMove: move } : {})}
            card={(row) => (
              <>
                <span className="c-card-h">
                  <Avatar name={row.company.name} size={20} />
                  <span className="fg-kb-card-t">{row.company.name}</span>
                </span>
                <span className="c-card-b">
                  <span className="c-cut">{row.note || row.company.city}</span>
                  <Face id={row.company.ownerId} />
                </span>
              </>
            )}
            columns={list.steps.map((step) => ({
              id: step.id,
              label: step.name,
              items: inStep(step.id),
            }))}
          />
        </div>
      ) : (
        <Nothing
          scene="tray"
          title="No company in this list"
          text={`Companies go through its steps: ${list.steps.map((s) => s.name).join(", ")}.`}
        />
      )}
      {editing ? <EditList list={list} onClose={() => setEditing(false)} /> : null}
    </Page>
  );
}

/** In the panel of a company: what the list says of it. */
function InList(props: { row: Row; list: CompanyList; onGone: () => void }) {
  const { act, say, can } = useCrm();
  const { row, list } = props;
  const remove = async () => {
    props.onGone();
    const input = { listId: list.id, companyIds: [row.companyId] };
    const done = await act("lists.remove", input, { ids: [row.id], gone: true });
    if (!done) return;
    say(`${row.company.name} removed from ${list.name}`, () =>
      act("lists.remove", { listId: list.id, restore: done.rowIds }),
    );
  };
  if (!can.write && !row.note) return null;
  return (
    <section className="c-sec">
      <h3>
        {list.name}
        {can.write ? (
          <Button size="sm" variant="ghost" className="c-h-end" onClick={() => void remove()}>
            Remove from the list
          </Button>
        ) : null}
      </h3>
      <Inline
        label="Note"
        placeholder="Write a note, like the day the contract ends"
        value={row.note}
        locked={!can.write}
        onSave={(note) =>
          void act("lists.note", { rowId: row.id, note }, { ids: [row.id], set: { note } })
        }
      />
    </section>
  );
}
