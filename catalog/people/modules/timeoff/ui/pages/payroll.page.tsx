// What moves in the payroll of a month: what to check before, then the file for the payroll tool.
import { ArrowLeft01Icon, ArrowRight01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { Table } from "@stackforge/ui/table";
import { useState } from "react";

import { addMonths } from "../../../../shared/days.ts";
import { save } from "../../../../shared/ui/files.ts";
import { Face, Group, Row } from "../../../../shared/ui/parts.tsx";
import { hrOnly } from "../../../../shared/ui/hr-only.tsx";
import { Page } from "../../../../shared/ui/shell.tsx";
import { inPeople } from "../../../../shared/ui/in-people.tsx";
import { useApp, useData, useRun, type Entry } from "../../../../shared/ui/store.tsx";
import { csv, day, first, KIND, month as named, span } from "../../../../shared/ui/words.ts";
import type { remind } from "../../actions/remind.action.ts";
import type { KindValue } from "../../domain/entities/leave.entity.ts";
import type { payrollMonth } from "../../queries/payroll-month.query.ts";

interface Line {
  id: string;
  name: string;
  days: Partial<Record<KindValue, number>>;
  note: string;
}
/** The columns shown; a kind that nobody took this month has none. */
const KINDS: readonly KindValue[] = ["paid", "rtt", "sick", "family", "unpaid", "school"];

function Payroll() {
  const app = useApp();
  const [month, setMonth] = useState(app.today.slice(0, 7));
  const data = useData<typeof payrollMonth>("timeoff.month", { month }).data;
  const { run } = useRun<typeof remind>("timeoff.remind");
  const [asked, setAsked] = useState<readonly string[]>([]);

  const noteOf = (person: Entry): string =>
    [
      person.startOn.startsWith(month) ? `Starts ${day(person.startOn, app.today)}` : "",
      person.leaveOn?.startsWith(month) ? `Leaves ${day(person.leaveOn, app.today)}` : "",
      person.contractEndOn?.startsWith(month)
        ? `Contract ends ${day(person.contractEndOn, app.today)}`
        : "",
    ]
      .filter(Boolean)
      .join(", ");
  const paid = app.list.filter(
    (p) => p.contract !== "contractor" && p.contract !== "temporary" && p.startOn <= `${month}-31`,
  );
  const lines: Line[] = paid
    .map((person) => ({
      id: person.id,
      name: person.name,
      days: data?.people.find((p) => p.personId === person.id)?.days ?? {},
      note: noteOf(person),
    }))
    .filter((line) => line.note !== "" || Object.keys(line.days).length > 0);
  const kinds = KINDS.filter((kind) => lines.some((line) => line.days[kind]));
  const checks = data?.checks ?? [];
  const step = (n: number) => () => setMonth(addMonths(month, n));
  return (
    <Page
      title="Payroll"
      views={<span className="pp-sub">{named(month)}</span>}
      actions={
        <>
          <IconButton icon={ArrowLeft01Icon} size="sm" label="Month before" onClick={step(-1)} />
          <IconButton icon={ArrowRight01Icon} size="sm" label="Month after" onClick={step(1)} />
          <Button
            size="sm"
            variant="primary"
            disabled={lines.length === 0}
            onClick={() =>
              save(
                `payroll-${month}.csv`,
                csv([
                  ["Person", ...KINDS.map((kind) => KIND[kind]), "Note"],
                  ...lines.map((l) => [l.name, ...KINDS.map((kind) => l.days[kind] ?? 0), l.note]),
                ]),
              )
            }
          >
            Export
          </Button>
        </>
      }
    >
      <div className="fg-ap-scroll">
        {checks.length > 0 ? (
          <Group title="To check before" count={checks.length}>
            {checks.map((check) => {
              const who = app.people.get(check.personId);
              const boss = app.people.get(who?.managerId ?? "");
              const waits = check.state === "waiting";
              const label = waits
                ? `Remind ${boss ? first(boss.name) : "HR"}`
                : `Ask ${first(who?.name ?? "them")}`;
              return (
                <Row
                  key={check.id}
                  lead={<Face id={check.personId} />}
                  title={waits ? "Time off not decided" : "Sick leave without a certificate"}
                  note={`${who?.name ?? "Someone who left"}, ${span(check.from, check.to, app.today)}`}
                  end={
                    <Button
                      size="sm"
                      disabled={asked.includes(check.id)}
                      onClick={() =>
                        run({ id: check.id }, () => {
                          setAsked((all) => [...all, check.id]);
                          app.say("Message sent");
                        })
                      }
                    >
                      {asked.includes(check.id) ? "Sent" : label}
                    </Button>
                  }
                />
              );
            })}
          </Group>
        ) : null}
        {data && lines.length === 0 ? (
          <EmptyView
            scene="done"
            title="Nothing moves"
            text={`No day off, no arrival and no departure in ${named(month)}.`}
          />
        ) : null}
        {lines.length > 0 ? (
          <Group title="What moves this month" count={`${lines.length} of ${paid.length}`}>
            <div className="pp-table">
              <Table
                label={`Payroll of ${named(month)}`}
                rows={lines}
                rowKey={(line: Line) => line.id}
                columns={[
                  {
                    key: "name",
                    header: "Person",
                    render: (line: Line) => (
                      <span className="fg-mline">
                        <Face id={line.id} />
                        {line.name}
                      </span>
                    ),
                  },
                  ...kinds.map((kind) => ({
                    key: kind,
                    header: KIND[kind],
                    align: "end" as const,
                    render: (line: Line) => line.days[kind] ?? "",
                  })),
                  {
                    key: "note",
                    header: "Note",
                    render: (line: Line) => <span className="fg-muted">{line.note}</span>,
                  },
                ]}
              />
            </div>
          </Group>
        ) : null}
      </div>
    </Page>
  );
}

export const payrollPage = page(
  { name: "payroll", path: "/payroll", title: "Payroll", access: "hr" },
  inPeople(hrOnly("Payroll", Payroll)),
);
