// A record beside its list: enough to act without leaving it.
import { ArrowDown01Icon, ArrowExpand01Icon, ArrowUp01Icon, XIcon } from "@forgeron/icons";
import { SidePanel } from "@stackforge/ui/blocks/app-view";
import { IconButton } from "@stackforge/ui/identity";
import type { ReactNode } from "react";

import { Activity } from "./activity.tsx";
import type { Kind } from "./api.ts";
import { Nothing, Wait } from "./parts.tsx";
import { IssuesOf } from "./issues.tsx";
import { RecordMenu } from "./record-menu.tsx";
import { Chips, DealsOf, Head, nameOf, PeopleOf } from "./record-parts.tsx";
import { NextSteps } from "./steps.tsx";
import { BASE, go, useCrm } from "./store.tsx";
import type { Peek } from "./use-peek.ts";
import { useRecord } from "./use-record.ts";

export function PeekPanel(props: {
  kind: Kind;
  id: string;
  peek: Peek;
  /** What the list itself says of this record. */
  note?: ReactNode;
}) {
  const { trail } = useCrm();
  const { peek, kind, id } = props;
  const on = { kind, id };
  const record = useRecord(on, 3);
  const { data } = record;
  const at = trail.indexOf(id);
  const step = (label: string, icon: typeof XIcon, to: string | undefined) => (
    <IconButton
      icon={icon}
      label={label}
      size="sm"
      disabled={to === undefined}
      onClick={() => to && peek.show(to)}
    />
  );
  const body = () => {
    if (data === undefined) return <Wait error={record.error} />;
    if (data === null)
      return <Nothing scene="lost" title="This record is gone" text="It was deleted." />;
    return (
      // The record before stays in sight until the next one comes, without being pressed.
      <div className="c-peek" key={nameKey(data)} inert={!record.mine}>
        <Head on={on} data={data} />
        <Chips on={on} data={data} />
        {props.note}
        <NextSteps on={on} steps={data.steps} />
        <DealsOf on={on} data={data} />
        <PeopleOf on={on} data={data} />
        <IssuesOf on={on} />
        <Activity entries={data.entries} />
      </div>
    );
  };
  return (
    <SidePanel
      label={data ? nameOf(data) : "Record"}
      onClose={peek.close}
      bar={
        <>
          <span className="c-peek-n">
            {step("Previous", ArrowUp01Icon, at > 0 ? trail[at - 1] : undefined)}
            {step("Next", ArrowDown01Icon, at < 0 ? undefined : trail[at + 1])}
          </span>
          <span className="fg-ap-end">
            <IconButton
              icon={ArrowExpand01Icon}
              label="Open the page"
              size="sm"
              onClick={() => go(`${BASE[kind]}/${id}`)}
            />
            {data && record.mine ? <RecordMenu on={on} data={data} onGone={peek.close} /> : null}
            <IconButton icon={XIcon} label="Close" size="sm" onClick={peek.close} />
          </span>
        </>
      }
    >
      {body()}
    </SidePanel>
  );
}

type Data = NonNullable<ReturnType<typeof useRecord>["data"]>;
const nameKey = (data: Data): string => (data.deal ?? data.person ?? data.company).id;
