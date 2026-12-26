// The page of a deal, a company or a person.
import { ArrowDown01Icon, ArrowLeft01Icon, ArrowUp01Icon, Tick02Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { useState } from "react";

import { Activity, type Only } from "./activity.tsx";
import type { Deal, Entry, Kind } from "./api.ts";
import { useChanges } from "./changes.ts";
import { Composer } from "./composer.tsx";
import { MoneyPick } from "./fields.tsx";
import { inText, plural } from "./format.ts";
import { IssuesOf } from "./issues.tsx";
import { Page } from "./page.tsx";
import { Go, ic, Nothing, Wait } from "./parts.tsx";
import { Properties } from "./properties.tsx";
import { RecordMenu } from "./record-menu.tsx";
import { Chips, DealsOf, Head, PeopleOf, useLocked } from "./record-parts.tsx";
import { NextSteps } from "./steps.tsx";
import { BASE, go, useCrm } from "./store.tsx";
import { usePhone } from "./use-phone.ts";
import { useRecord } from "./use-record.ts";

const PLACE: Record<Kind, string> = { deal: "Deals", company: "Companies", person: "People" };
const STEP = 50;
const MOST = 1000;

/** The stages of an open deal, pressed to move it; or how it ended. */
function StageTrack({ deal, locked }: { deal: Deal; locked: boolean }) {
  const { setup, stage } = useCrm();
  const { move } = useChanges();
  const open = setup.stages.filter((s) => s.end === null);
  const end = stage(deal.stageId)?.end;
  if (end) {
    const why = deal.reason ? `, ${deal.reason.toLowerCase()}` : "";
    return (
      <div className={`c-end c-end-${end}`}>
        {end === "won" ? "Won" : "Lost"} {inText(deal.closedOn, setup.today)}
        {why}
        {locked ? null : (
          <Button size="sm" variant="ghost" onClick={() => void move([deal], open.at(-1)!.id)}>
            Reopen
          </Button>
        )}
      </div>
    );
  }
  const at = open.findIndex((s) => s.id === deal.stageId);
  return (
    <div className="c-track" role="group" aria-label="Stage">
      {open.map((s, i) => (
        <button
          type="button"
          key={s.id}
          title={s.name}
          data-state={i < at ? "done" : i === at ? "now" : undefined}
          aria-pressed={i === at}
          disabled={locked}
          onClick={() => i !== at && void move([deal], s.id)}
        >
          <i />
          <span className="c-cut">{s.name}</span>
          {i === at && deal.days ? (
            <span className={deal.stalled ? "c-stall" : "fg-faint"}>
              {plural(deal.days, "day")}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

export function RecordPage({ kind, id }: { kind: Kind; id: string }) {
  const { trail, setup, can, stage } = useCrm();
  const { move } = useChanges();
  const [entries, setEntries] = useState(STEP);
  const [only, setOnly] = useState<Only>("all");
  const [reply, setReply] = useState<Entry | null>(null);
  const on = { kind, id };
  const record = useRecord(on, entries, only);
  const data = record.mine ? record.data : undefined;
  const at = trail.indexOf(id);
  const step = (by: number) => {
    const to = trail[at + by];
    if (to) go(`${BASE[kind]}/${to}`);
  };
  const back = (
    <Go to={BASE[kind]} className="c-back">
      {ic(ArrowLeft01Icon)}
      {PLACE[kind]}
    </Go>
  );
  if (!data)
    return (
      <Page title={back}>
        {data === null ? (
          <Nothing
            scene="lost"
            title="This record is gone"
            text="It was deleted, or you no longer have access to it."
            action={
              <Button size="sm" onClick={() => go(BASE[kind])}>
                Back to {PLACE[kind]}
              </Button>
            }
          />
        ) : (
          <Wait error={record.error} />
        )}
      </Page>
    );
  const { deal } = data;
  const won = setup.stages.find((s) => s.end === "won");
  const open = deal !== null && stage(deal.stageId)?.end === null;
  return (
    <Page
      title={back}
      actions={
        <>
          {at >= 0 ? (
            <>
              <IconButton
                icon={ArrowUp01Icon}
                label="Previous"
                size="sm"
                disabled={at === 0}
                onClick={() => step(-1)}
              />
              <IconButton
                icon={ArrowDown01Icon}
                label="Next"
                size="sm"
                disabled={at === trail.length - 1}
                onClick={() => step(1)}
              />
            </>
          ) : null}
          <RecordMenu on={on} data={data} />
          {open && won && can.deal(deal) ? (
            <Button size="sm" onClick={() => void move([deal], won.id)}>
              {ic(Tick02Icon)}Won
            </Button>
          ) : null}
        </>
      }
    >
      <Body
        on={on}
        data={data}
        reply={reply}
        setReply={setReply}
        only={only}
        setOnly={setOnly}
        onMore={
          data.more && entries < MOST ? () => setEntries(Math.min(MOST, entries + STEP)) : undefined
        }
      />
    </Page>
  );
}

function Body(props: {
  on: { kind: Kind; id: string };
  data: NonNullable<ReturnType<typeof useRecord>["data"]>;
  reply: Entry | null;
  setReply: (entry: Entry | null) => void;
  only: Only;
  setOnly: (only: Only) => void;
  onMore: (() => void) | undefined;
}) {
  const { can } = useCrm();
  const { editDeals } = useChanges();
  const phone = usePhone();
  const { on, data } = props;
  const { deal } = data;
  const locked = useLocked(data);
  return (
    <div className="fg-ap-page">
      <div className="fg-ap-d">
        <div className="fg-ap-d-col">
          <div className="c-headline">
            <Head on={on} data={data} />
            {deal && !phone ? (
              <span className="c-big">
                <MoneyPick
                  label="Value"
                  value={deal.value}
                  locked={locked}
                  onChange={(value) => void editDeals([deal.id], { value })}
                />
              </span>
            ) : null}
          </div>
          {phone ? <Chips on={on} data={data} /> : null}
          {deal ? <StageTrack deal={deal} locked={locked} /> : null}
          <NextSteps on={on} steps={data.steps} />
          {can.write ? (
            <Composer on={on} data={data} reply={props.reply} onDone={() => props.setReply(null)} />
          ) : null}
          <Activity
            entries={data.entries}
            only={props.only}
            onOnly={props.setOnly}
            onReply={(entry) => props.setReply({ ...entry })}
            onMore={props.onMore}
          />
        </div>
      </div>
      <aside className="fg-ap-props c-props" aria-label="Details">
        <Properties data={data} locked={locked} />
        <DealsOf on={on} data={data} />
        <PeopleOf on={on} data={data} />
        <IssuesOf on={on} />
      </aside>
    </div>
  );
}
