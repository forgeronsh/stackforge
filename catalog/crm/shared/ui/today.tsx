// Today: who waits for an answer, what is planned, and beside it where the quarter stands.
import { MailReply01Icon, PlusIcon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Progress } from "@stackforge/ui/marks";

import type { getToday } from "../../modules/records/index.ts";
import { daysBetween } from "../domain/day.ts";
import { useCached, type Today } from "./api.ts";
import { plural, whenText } from "./format.ts";
import { Page } from "./page.tsx";
import { Go, ic, Nothing, Wait, Word } from "./parts.tsx";
import { StepLine } from "./steps.tsx";
import { BASE, go, useCrm } from "./store.tsx";

type PlannedStep = Today["steps"][number];

/** The steps by when they are due: late, today, within a week, later. */
function groups(steps: readonly PlannedStep[], today: string): [string, PlannedStep[]][] {
  const away = (step: PlannedStep) => (step.dueOn === null ? 99 : daysBetween(today, step.dueOn));
  const between = (from: number, to: number) =>
    steps.filter((step) => away(step) >= from && away(step) < to).sort((a, b) => away(a) - away(b));
  return [
    ["Late", between(-Infinity, 0)],
    ["Today", between(0, 1)],
    ["Next days", between(1, 7)],
    ["Later", between(7, Infinity)],
  ];
}

export function TodayPage() {
  const { can, live, setCreating } = useCrm();
  const found = useCached<typeof getToday>("records.today", {});
  const { data } = found;
  const steps = live(data?.steps ?? []);
  const newDeal = (
    <Button
      size="sm"
      variant="primary"
      aria-label="New deal"
      onClick={() => setCreating({ kind: "deal" })}
    >
      {ic(PlusIcon)}
      <Word>New deal</Word>
    </Button>
  );
  return (
    <Page title={<b>Today</b>} actions={can.write && !data?.empty ? newDeal : null}>
      {!data ? (
        <Wait error={found.error} />
      ) : data.empty ? (
        <Start />
      ) : (
        <div className="fg-ap-page">
          <div className="fg-ap-d">
            <div className="fg-ap-d-col">
              {!data.waiting.length && !steps.length ? (
                <Nothing
                  scene="done"
                  title="All done"
                  text="Nobody waits for you, and nothing is planned."
                />
              ) : null}
              <Waiting entries={data.waiting} />
              {groups(steps, data.today).map(([name, list]) =>
                list.length ? (
                  <section className="fg-ap-sec" key={name}>
                    <h2 className="fg-ap-sec-h">
                      {name}
                      <span className="fg-ap-n">{list.length}</span>
                    </h2>
                    {list.map((step) => (
                      <StepLine key={step.id} step={step} where={<Where step={step} />} />
                    ))}
                  </section>
                ) : null,
              )}
            </div>
          </div>
          <Quarter data={data} />
        </div>
      )}
    </Page>
  );
}

const Where = ({ step }: { step: PlannedStep }) => (
  <Go
    to={step.deal ? `${BASE.deal}/${step.deal.id}` : `${BASE.company}/${step.company.id}`}
    className="c-link c-where"
  >
    <Avatar name={step.company.name} size={16} />
    <span className="c-cut">{step.company.name}</span>
  </Go>
);

/** A CRM that holds nothing: its first company, or a file. */
function Start() {
  const { can, setCreating } = useCrm();
  return (
    <Nothing
      scene="parts"
      title="Start with your customers"
      text="Bring your companies from a file, or add the first one by hand."
      action={
        can.write ? (
          <span className="fg-bar">
            {can.manage ? (
              <Button size="sm" variant="primary" onClick={() => go("/import")}>
                Import a file
              </Button>
            ) : null}
            <Button size="sm" onClick={() => setCreating({ kind: "company" })}>
              New company
            </Button>
          </span>
        ) : null
      }
    />
  );
}

function Waiting({ entries }: { entries: Today["waiting"] }) {
  const { setup, can } = useCrm();
  if (!entries.length) return null;
  return (
    <section className="fg-ap-sec">
      <h2 className="fg-ap-sec-h">Waiting for your answer</h2>
      {entries.map((entry) => (
        <button
          type="button"
          key={entry.id}
          className="c-reply"
          onClick={() =>
            go(entry.deal ? `${BASE.deal}/${entry.deal.id}` : `${BASE.company}/${entry.company.id}`)
          }
        >
          <Avatar name={entry.from ?? entry.company.name} size={28} />
          <span>
            <b>{entry.from ?? entry.company.name}</b>
            <time dateTime={entry.at}>{whenText(entry.at, setup.today)}</time>
            <span>{entry.body}</span>
          </span>
          {can.write ? <span className="c-reply-go">{ic(MailReply01Icon)}</span> : null}
        </button>
      ))}
    </section>
  );
}

function Quarter({ data }: { data: Today }) {
  const { money, can, pages } = useCrm();
  const { won, target, stalled, stalledCount } = data;
  return (
    <aside className="fg-ap-props c-props" aria-label="The quarter">
      <section className="fg-ap-sec">
        <h2 className="fg-ap-sec-h">This quarter</h2>
        <span className="c-fig">{money(won)}</span>
        {target ? (
          <>
            <Progress
              value={Math.min(100, (won / target) * 100)}
              aria-label="Won against the target"
            />
            <span className="fg-faint">won, for a target of {money(target)}</span>
          </>
        ) : (
          <span className="fg-faint">
            won so far{can.settings ? ". " : ""}
            {can.settings ? <Go to="/settings">Set a target</Go> : null}
          </span>
        )}
      </section>
      {stalled.length ? (
        <section className="fg-ap-sec">
          <h2 className="fg-ap-sec-h">
            Not moving
            <span className="fg-ap-n">{stalledCount}</span>
          </h2>
          {stalled.map((deal) => (
            <button
              type="button"
              className="c-dealline"
              key={deal.id}
              onClick={() => go(`${BASE.deal}/${deal.id}`)}
            >
              <b>{deal.name}</b>
              <span className="c-stall">{plural(deal.days, "day")}</span>
            </button>
          ))}
          {stalledCount > stalled.length ? (
            <Button
              size="sm"
              variant="ghost"
              className="c-add"
              onClick={() => {
                pages.set("deals", { view: "stalled", filters: { activity: ["stalled"] } });
                go("/deals");
              }}
            >
              See all
            </Button>
          ) : null}
        </section>
      ) : null}
    </aside>
  );
}
