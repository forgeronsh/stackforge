// How the desk does: the figures, what people write about, who answers.
import { page } from "@stackforge/sdk";
import { useState } from "react";

import { useDesk } from "../../../../shared/ui/desk.tsx";
import { Frame, inDesk } from "../../../../shared/ui/frame.tsx";
import { Nothing, Waiting } from "../../../../shared/ui/parts.tsx";
import { Who } from "../../../../shared/ui/people.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { usePeople } from "../../../../shared/ui/use-people.ts";
import type { reportTickets } from "../../queries/report-tickets.query.ts";
import { MetricTabs, type Range } from "../metric-tabs.tsx";

function Reports() {
  const desk = useDesk();
  const [range, setRange] = useState<Range>(30);
  const { data: report, error } = useRead<typeof reportTickets>("tickets.report", { days: range });
  const people = usePeople(report?.people.map((p) => p.personId));
  const topics = (report?.labels ?? [])
    .flatMap(({ labelId, count }) => {
      const label = desk.labels.find((l) => l.id === labelId);
      return label && count > 0 ? [{ ...label, count }] : [];
    })
    .toSorted((a, b) => b.count - a.count)
    .slice(0, 8);
  const most = topics[0]?.count ?? 1;
  const all = topics.reduce((sum, t) => sum + t.count, 0);
  const silent = report && report.now.opened + report.before.opened + report.now.solved === 0;
  return (
    <Frame people={people} title={<h1 className="hd-title">Reports</h1>}>
      {!report ? (
        <Waiting error={error} />
      ) : silent && range === 90 ? (
        <Nothing
          scene="tray"
          title="Nothing to count yet"
          text="The figures start with the first ticket."
        />
      ) : (
        <div className="hd-page hd-page-wide">
          <MetricTabs report={report} range={range} onRange={setRange} />
          <div className="hd-two">
            {topics.length ? (
              <section className="fg-sect">
                <h2 className="fg-b-h3">What people write about</h2>
                <ol className="fg-barlist" aria-label="Tickets by label">
                  {topics.map((t) => (
                    <li key={t.id}>
                      <span className="fg-bar" style={{ width: `${(t.count / most) * 100}%` }} />
                      <span>{t.name}</span>
                      <span className="fg-v">{t.count}</span>
                      <span className="fg-pct">{Math.round((t.count / all) * 100)}%</span>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
            {report.people.length ? (
              <section className="fg-sect">
                <h2 className="fg-b-h3">Team</h2>
                <div>
                  {report.people.map((p) => (
                    <span key={p.personId} className="hd-item">
                      <Who id={p.personId} size={20} />
                      <span className="hd-cut">{people.name(p.personId)}</span>
                      <span className="fg-faint">
                        {p.replies === 1 ? "1 reply" : `${p.replies} replies`}
                      </span>
                      <span className="hd-num" title="Replied on time">
                        {p.onTime === null ? "" : `${Math.round(p.onTime)}%`}
                      </span>
                    </span>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </div>
      )}
    </Frame>
  );
}

export const reportsPage = page(
  { name: "reports", path: "/reports", title: "Reports", access: "read" },
  inDesk(Reports),
);
