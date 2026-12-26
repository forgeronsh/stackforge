// All requests, for an admin: the late ones first, filters, and the list as a file.
import { LeftToRightListBulletIcon, UserIcon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useLocation } from "@stackforge/sdk/pages";
import {
  EmptyView,
  FilterButton,
  type FilterField,
  FilterLine,
  type FilterValues,
} from "@stackforge/ui/blocks/app-view";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Pills } from "@stackforge/ui/trame-marks";
import { useState } from "react";

import { People } from "../../../../shared/ui/app.tsx";
import { TypeMark } from "../../../../shared/ui/flow-view.tsx";
import { Frame } from "../../../../shared/ui/frame.tsx";
import { useKept } from "../../../../shared/ui/kept.ts";
import { Waiting } from "../../../../shared/ui/waiting.tsx";
import type { listRequests } from "../../queries/list-requests.query.ts";
import { save, toCsv } from "../export.ts";
import { Row } from "../row.tsx";
import { Panel, type Listed } from "../walk.tsx";

type View = "open" | "late" | "closed";

const isLate = (r: Listed) => r.dueAt !== null && Date.parse(r.dueAt) < Date.now();

const unique = <T, K>(list: readonly T[], key: (item: T) => K): T[] => [
  ...new Map(list.map((item) => [key(item), item])).values(),
];

function All() {
  const { search } = useLocation();
  const [view, setView] = useState<View>("open");
  const [filters, setFilters] = useState<FilterValues>({});
  const { data, error } = useKept<typeof listRequests>(
    "requests.list",
    { scope: "all", closed: view === "closed", limit: 500 },
    { live: "requests" },
  );
  const open = search.get("open") ?? undefined;
  const all = data?.requests ?? [];
  const names = new Map((data?.people ?? []).map((p) => [p.id, p]));
  const fields: FilterField[] = [
    {
      id: "type",
      label: "Type",
      icon: LeftToRightListBulletIcon,
      options: unique(all, (r) => r.typeId).map((r) => ({
        value: r.typeId,
        label: r.typeName,
        glyph: <TypeMark icon={r.icon} />,
      })),
    },
    {
      id: "by",
      label: "Asked by",
      icon: UserIcon,
      options: unique(all, (r) => r.byId).map((r) => {
        const name = names.get(r.byId)?.name ?? "Someone";
        return { value: r.byId, label: name, glyph: <Avatar name={name} size={16} /> };
      }),
    },
  ];
  const passes = (id: string, value: string) => filters[id]?.includes(value) ?? true;
  const rows = all
    .filter((r) => (view === "late" ? isLate(r) : true))
    .filter((r) => passes("type", r.typeId) && passes("by", r.byId))
    .sort((a, b) => Number(isLate(b)) - Number(isLate(a)));
  const late = view === "closed" ? 0 : all.filter(isLate).length;
  const filtered = Object.keys(filters).length > 0;
  return (
    <Frame
      place="all"
      title={
        <>
          <b>All requests</b>
          <Pills<View>
            label="Show"
            value={view}
            onChange={setView}
            options={[
              { value: "open", label: "Open" },
              { value: "late", label: "Late", ...(late > 0 ? { count: late } : {}) },
              { value: "closed", label: "Closed" },
            ]}
          />
        </>
      }
      actions={
        <>
          <FilterButton fields={fields} value={filters} onChange={setFilters} />
          <Button
            size="sm"
            variant="ghost"
            className="rq-export"
            disabled={rows.length === 0}
            onClick={() =>
              save(
                "requests.csv",
                toCsv(rows, (id) => names.get(id)?.name ?? ""),
              )
            }
          >
            Export
          </Button>
        </>
      }
    >
      {data ? (
        <People of={data.people}>
          <div className="fg-ap-fill fg-ap-main">
            <FilterLine fields={fields} value={filters} onChange={setFilters} />
            <div className="fg-ap-scroll">
              {rows.map((r) => (
                <Row
                  key={r.id}
                  request={r}
                  by
                  open={r.id === open}
                  onOpen={() => navigate(`/all?open=${r.id}`)}
                />
              ))}
              {rows.length > 0 ? null : (
                <EmptyView
                  scene={view === "late" ? "done" : "search"}
                  title={view === "late" ? "Nothing is late" : "No request here"}
                  text={
                    filtered
                      ? "Change the filters to see more."
                      : view === "late"
                        ? "Everyone answered in time."
                        : "The requests of the Organization come here."
                  }
                  action={
                    filtered ? (
                      <Button onClick={() => setFilters({})}>Clear the filters</Button>
                    ) : null
                  }
                />
              )}
            </div>
            {open ? <Panel base="/all" id={open} list={rows} /> : null}
          </div>
        </People>
      ) : (
        <Waiting error={error} />
      )}
    </Frame>
  );
}

export const allPage = page(
  { name: "all", path: "/all", title: "All requests", access: "admin" },
  All,
);
