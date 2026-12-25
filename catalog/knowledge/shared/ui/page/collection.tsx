// The pages under this one, as a table or a board, with one property each.
import { Add01Icon, KanbanIcon, ListViewIcon, Settings01Icon } from "@forgeron/icons";
import { Link, navigate, useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Segmented } from "@stackforge/ui/controls";
import { Input, Textarea } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";
import { Popover } from "@stackforge/ui/popover";
import { useState } from "react";

import { Ico, isLate, isVerified, State } from "../bits.tsx";
import { shortDay } from "../dates.ts";
import { Face, useNames } from "../names.tsx";
import { pathOf, titleOf, useWiki, type PageLine } from "../wiki.tsx";
import type { updatePage } from "../../../modules/pages/index.ts";

const ALL = "\u0000all";
const COLUMNS: [label: string, holds: (page: PageLine) => boolean][] = [
  ["Draft", (p) => p.status !== "published"],
  ["Published", (p) => p.status === "published" && !isLate(p) && !isVerified(p)],
  ["To check", isLate],
  ["Verified", isVerified],
];

type Value = NonNullable<PageLine["collection"]>;

/** The name of the property and the values it takes, one per line. */
function Property({ page, value }: { page: string; value: Value }) {
  const wiki = useWiki();
  const update = useAction<typeof updatePage>("pages.update");
  const [open, setOpen] = useState(false);
  return (
    <Popover
      label="Column"
      align="end"
      width={260}
      open={open}
      onOpenChange={setOpen}
      trigger={<IconButton icon={Settings01Icon} label="Set the column up" size="sm" />}
    >
      <form
        className="k-form"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const label = String(form.get("label")).trim() || value.label;
          const lines = String(form.get("options")).split("\n");
          const options = [...new Set(lines.map((l) => l.trim().slice(0, 60)).filter(Boolean))];
          setOpen(false);
          void wiki.attempt(() =>
            update.run({ page, collection: { label, options: options.slice(0, 50) } }),
          );
        }}
      >
        <label className="k-field">
          <span>Column</span>
          <Input name="label" maxLength={60} defaultValue={value.label} />
        </label>
        <label className="k-field">
          <span>Its values, one per line</span>
          <Textarea name="options" rows={4} defaultValue={value.options.join("\n")} />
        </label>
        <Button size="sm" type="submit" className="k-self">
          Save
        </Button>
      </form>
    </Popover>
  );
}

export function Collection({ page, canWrite }: { page: PageLine; canWrite: boolean }) {
  const wiki = useWiki();
  const names = useNames();
  const update = useAction<typeof updatePage>("pages.update");
  const [view, setView] = useState("table");
  const [by, setBy] = useState(ALL);
  const collection = page.collection!;
  const { label, options } = collection;
  const rows = wiki.tree.under(page.id).filter((p) => by === ALL || p.tag === by);
  const values = options.map((value) => ({ value, label: value }));
  return (
    <section className="k-coll" aria-label="Pages under this one">
      <div className="k-coll-h">
        {options.length > 0 ? (
          <SelectMenu
            variant="chip"
            label={label}
            value={by}
            onChange={(value) => setBy(value ?? ALL)}
            options={[{ value: ALL, label: `${label}: all` }, ...values]}
          />
        ) : null}
        <span className="k-push">
          {canWrite ? <Property page={page.id} value={collection} /> : null}
          <Segmented
            label="View"
            value={view}
            onChange={setView}
            options={[
              { value: "table", label: <Ico i={ListViewIcon} />, ariaLabel: "Table" },
              { value: "board", label: <Ico i={KanbanIcon} />, ariaLabel: "Board" },
            ]}
          />
          {wiki.writes(page.spaceId) ? (
            <Button size="sm" onClick={() => wiki.write({ space: page.spaceId, parent: page.id })}>
              <Ico i={Add01Icon} />
              New page
            </Button>
          ) : null}
        </span>
      </div>
      {view === "table" ? (
        <div className="k-tb-w">
          <table className="k-table">
            <thead>
              <tr>
                <th>Page</th>
                <th>{label}</th>
                <th>Owner</th>
                <th>Verified</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} onClick={() => navigate(pathOf(p.id))}>
                  <td onClick={(event) => event.stopPropagation()}>
                    <Link to={pathOf(p.id)}>{titleOf(p)}</Link>
                  </td>
                  <td onClick={(event) => event.stopPropagation()}>
                    {canWrite && options.length > 0 ? (
                      <SelectMenu
                        variant="chip"
                        label={`${label} of ${titleOf(p)}`}
                        placeholder="Choose"
                        value={p.tag}
                        options={values}
                        onChange={(tag) => void wiki.attempt(() => update.run({ page: p.id, tag }))}
                      />
                    ) : (
                      p.tag
                    )}
                  </td>
                  <td>
                    <span className="k-own">
                      <Face id={p.ownerId} />
                      {names.first(p.ownerId)}
                    </span>
                  </td>
                  <td>{isVerified(p) ? shortDay(p.verifiedUntil!) : <State page={p} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="k-board">
          {COLUMNS.map(([name, holds]) => {
            const held = rows.filter(holds);
            if (name === "Published" && held.length === 0) return null;
            return (
              <div key={name}>
                <div className="k-lab">
                  {name} <span>{held.length}</span>
                </div>
                {held.map((p) => (
                  <Link key={p.id} className="k-tile" to={pathOf(p.id)}>
                    <b>{titleOf(p)}</b>
                    <span>
                      {p.tag ?? ""}
                      <Face id={p.ownerId} />
                    </span>
                  </Link>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {rows.length === 0 ? <p className="k-help">No page here yet.</p> : null}
    </section>
  );
}
