// To decide: what waits for the person, the most urgent first, and the request beside it.
import { ArrowLeft01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useLocation } from "@stackforge/sdk/pages";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Checkbox } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { useEffect, useState, useSyncExternalStore } from "react";

import { euro, turnOf } from "../../../../shared/flow/flow.ts";
import { Face, People, useApp, usePeople } from "../../../../shared/ui/app.tsx";
import { TimeLeft } from "../../../../shared/ui/flow-view.tsx";
import { Frame } from "../../../../shared/ui/frame.tsx";
import { heldStore, settled } from "../../../../shared/ui/held.ts";
import { useKept } from "../../../../shared/ui/kept.ts";
import { Waiting } from "../../../../shared/ui/waiting.tsx";
import type { listRequests } from "../../queries/list-requests.query.ts";
import { NewRequest } from "../new-request.tsx";
import { RequestView } from "../request-view.tsx";
import { useAnswer } from "../use-answer.ts";
import { useWalk, Walk, type Listed } from "../walk.tsx";

/** One region at a time below this width: after an answer, back to the list. */
const NARROW = "(max-width: 900px)";
const to = (id: string) => navigate(`/?open=${id}`, { replace: true });

function Item(props: {
  request: Listed;
  on: boolean;
  picked: boolean | null;
  pick: (on: boolean) => void;
}) {
  const { name } = usePeople();
  const { request: r, on, picked, pick } = props;
  return (
    <div className="rq-item" data-sel={picked ? "" : undefined}>
      <button
        type="button"
        className="fg-ap-note"
        data-on={on ? "" : undefined}
        aria-current={on ? "true" : undefined}
        onClick={() => navigate(`/?open=${r.id}`)}
      >
        <Face id={r.byId} />
        <b>{name(r.byId)}</b>
        <time>
          <TimeLeft status={r.status} dueAt={r.dueAt} />
        </time>
        <small>
          <span>{r.title}</span>
          {r.amount === null ? null : <span className="rq-num">{euro(r.amount)}</span>}
        </small>
      </button>
      {picked === null ? null : (
        <Checkbox
          label={<span className="fg-sr">Select {r.title}</span>}
          checked={picked}
          onChange={(e) => pick(e.currentTarget.checked)}
        />
      )}
    </div>
  );
}

function Nothing() {
  const { admin, ready } = useApp();
  if (admin && !ready)
    return (
      <EmptyView
        scene="parts"
        title="Say who approves"
        text="Requests need to know who answers for Direction, Finance and the others."
        action={
          <Button variant="primary" onClick={() => navigate("/settings")}>
            Open the settings
          </Button>
        }
      />
    );
  return (
    <EmptyView
      scene="done"
      title="Nothing waits for you"
      text="You are told here and by mail when someone needs your answer."
      action={<Button onClick={() => navigate("/mine")}>See my requests</Button>}
    />
  );
}

function Lists({ list }: { list: readonly Listed[] }) {
  const { me } = useApp();
  const { search } = useLocation();
  const { approve } = useAnswer();
  const [selected, setSelected] = useState<readonly string[]>([]);
  const open = search.get("open") ?? undefined;
  const request = list.find((r) => r.id === open) ?? list[0];
  const { prev, next } = useWalk(list, request?.id, to, () => setSelected([]));
  if (!request) return <Nothing />;

  // A task is done one at a time, on its request.
  const votes = (r: Listed) => turnOf(r.steps, me)?.kind === "approval";
  const picked = selected.filter((id) => list.some((r) => r.id === id));
  const after = () => {
    const then = next ?? prev;
    navigate(then && !matchMedia(NARROW).matches ? `/?open=${then.id}` : "/", { replace: true });
  };
  return (
    <div className="fg-ap-read" data-reading={open === request.id ? "" : undefined}>
      <div className={picked.length > 0 ? "fg-ap-read-l rq-anysel" : "fg-ap-read-l"}>
        {list.map((r) => (
          <Item
            key={r.id}
            request={r}
            on={r.id === request.id}
            picked={votes(r) ? picked.includes(r.id) : null}
            pick={(on) => setSelected(on ? [...picked, r.id] : picked.filter((id) => id !== r.id))}
          />
        ))}
        {picked.length > 0 ? (
          <div className="rq-bulk">
            <span className="fg-grow">{picked.length} selected</span>
            <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
              Clear
            </Button>
            <Button
              size="sm"
              onClick={() => {
                approve(`${picked.length} approved.`, picked);
                setSelected([]);
              }}
            >
              Approve {picked.length}
            </Button>
          </div>
        ) : null}
      </div>
      <div className="fg-ap-read-r">
        <Walk
          request={request}
          prev={prev}
          next={next}
          to={to}
          start={
            <span className="fg-ap-only-phone">
              <IconButton
                icon={ArrowLeft01Icon}
                label="Back to the list"
                onClick={() => navigate("/", { replace: true })}
              />
            </span>
          }
        />
        <RequestView key={request.id} id={request.id} after={after} />
      </div>
    </div>
  );
}

function Decide() {
  const { data, error } = useKept<typeof listRequests>(
    "requests.list",
    { scope: "decide" },
    { live: "requests" },
  );
  const hidden = useSyncExternalStore(heldStore.subscribe, heldStore.hidden);
  useEffect(settled, [data]);
  return (
    <Frame place="decide" title={<b>To decide</b>} actions={<NewRequest />}>
      {data ? (
        <People of={data.people}>
          <Lists list={data.requests.filter((r) => !hidden.has(r.id))} />
        </People>
      ) : (
        <Waiting error={error} />
      )}
    </Frame>
  );
}

export const decidePage = page(
  { name: "decide", path: "/", title: "To decide", access: "read" },
  Decide,
);
