// My requests: what needs the person first, then what is under way, then what is over.
import { page } from "@stackforge/sdk";
import { navigate, useLocation } from "@stackforge/sdk/pages";
import { EmptyView, ListGroup } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { useState } from "react";

import { People } from "../../../../shared/ui/app.tsx";
import { Frame } from "../../../../shared/ui/frame.tsx";
import { useKept } from "../../../../shared/ui/kept.ts";
import { Waiting } from "../../../../shared/ui/waiting.tsx";
import type { listRequests } from "../../queries/list-requests.query.ts";
import { NewRequest } from "../new-request.tsx";
import { OVER, Row } from "../row.tsx";
import { Panel, type Listed } from "../walk.tsx";

const PARTS: ReadonlyArray<readonly [string, ReadonlyArray<Listed["status"]>]> = [
  ["Needs you", ["sent-back", "draft"]],
  ["In progress", ["waiting", "doing"]],
  ["Closed", OVER],
];

function Groups({ requests }: { requests: readonly Listed[] }) {
  const { search } = useLocation();
  const [shut, setShut] = useState<readonly string[]>([]);
  const open = search.get("open") ?? undefined;
  const parts = PARTS.map(
    ([title, statuses]) => [title, requests.filter((r) => statuses.includes(r.status))] as const,
  ).filter(([, list]) => list.length > 0);
  if (parts.length === 0)
    return (
      <EmptyView
        scene="tray"
        title="You have not asked for anything"
        text="Time off, a purchase, an access: say what you need and see who approves it."
        action={<Button onClick={() => navigate("/new")}>New request</Button>}
      />
    );
  const show = (r: Listed) =>
    navigate(r.status === "draft" ? `/new/${r.typeId}?from=${r.id}` : `/mine?open=${r.id}`);
  const toggle = (title: string) =>
    setShut(shut.includes(title) ? shut.filter((t) => t !== title) : [...shut, title]);
  return (
    <div className="fg-ap-fill fg-ap-main">
      <div className="fg-ap-scroll">
        {parts.map(([title, list]) => (
          <ListGroup
            key={title}
            label={title}
            count={list.length}
            closed={shut.includes(title)}
            onToggle={() => toggle(title)}
          >
            {list.map((r) => (
              <Row key={r.id} request={r} open={r.id === open} onOpen={() => show(r)} />
            ))}
          </ListGroup>
        ))}
      </div>
      {open ? (
        <Panel
          base="/mine"
          id={open}
          list={parts.flatMap(([, list]) => list).filter((r) => r.status !== "draft")}
        />
      ) : null}
    </div>
  );
}

function Mine() {
  const { data, error } = useKept<typeof listRequests>(
    "requests.list",
    { scope: "mine" },
    { live: "requests" },
  );
  return (
    <Frame place="mine" title={<b>My requests</b>} actions={<NewRequest main />}>
      {data ? (
        <People of={data.people}>
          <Groups requests={data.requests} />
        </People>
      ) : (
        <Waiting error={error} />
      )}
    </Frame>
  );
}

export const minePage = page(
  { name: "mine", path: "/mine", title: "My requests", access: "read" },
  Mine,
);
