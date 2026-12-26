// Who arrives and who leaves, each with its checklist beside.
import { page } from "@stackforge/sdk";
import { navigate, useLocation } from "@stackforge/sdk/pages";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { PixelBar } from "@stackforge/ui/trame-marks";

import { Face, Group, Row } from "../../../../shared/ui/parts.tsx";
import { Page } from "../../../../shared/ui/shell.tsx";
import { inPeople } from "../../../../shared/ui/in-people.tsx";
import { useApp } from "../../../../shared/ui/store.tsx";
import { day } from "../../../../shared/ui/words.ts";
import { JourneyPanel } from "../journey-panel.tsx";
import { NewJourneyDialog } from "../new-journey-dialog.tsx";

const open = (id: string | null) => navigate(id ? `/arrivals?see=${id}` : "/arrivals");

function Arrivals() {
  const app = useApp();
  const { search } = useLocation();
  const list = [
    ...app.journeys.filter((j) => j.kind === "arrival"),
    ...app.journeys.filter((j) => j.kind === "departure"),
  ];
  const seen = list.find((j) => j.id === search.get("see"));
  const fresh = search.get("new");
  const move = (step: 1 | -1) => {
    const next = list[list.indexOf(seen!) + step];
    if (next) open(next.id);
  };
  return (
    <Page
      title="Arrivals"
      actions={
        app.hr ? (
          <Button size="sm" variant="primary" onClick={() => navigate("/arrivals?new=arrival")}>
            New<span className="fg-ap-word">arrival</span>
          </Button>
        ) : undefined
      }
    >
      <div className="fg-ap-fill fg-ap-main">
        {list.length === 0 ? (
          <EmptyView
            scene="tray"
            title="Nobody arrives or leaves"
            text="The next arrival shows here with its steps."
          />
        ) : (
          <div className="fg-ap-scroll">
            {(["arrival", "departure"] as const).map((kind) => {
              const journeys = list.filter((j) => j.kind === kind);
              if (journeys.length === 0) return null;
              return (
                <Group
                  key={kind}
                  title={kind === "arrival" ? "Arriving" : "Leaving"}
                  count={journeys.length}
                >
                  {journeys.map((journey) => {
                    const who = app.people.get(journey.personId);
                    const done = journey.steps.filter((step) => step.done).length;
                    const next = journey.steps
                      .filter((step) => !step.done)
                      .sort((a, b) => a.due.localeCompare(b.due))[0];
                    return (
                      <Row
                        key={journey.id}
                        className="pp-dir"
                        open={seen === journey}
                        lead={<Face id={journey.personId} />}
                        title={who?.name ?? "Someone who left"}
                        note={
                          <>
                            <span>{who?.title}</span>
                            <span className="pp-w">
                              {next ? `Next: ${next.title}` : "All done"}
                            </span>
                          </>
                        }
                        onClick={() => open(seen === journey ? null : journey.id)}
                        end={
                          <>
                            <span className="pp-w pp-bar">
                              <PixelBar
                                value={done}
                                max={Math.max(1, journey.steps.length)}
                                label={`${done} of ${journey.steps.length} steps done`}
                              />
                            </span>
                            <span className="pp-date">{day(journey.on, app.today)}</span>
                          </>
                        }
                      />
                    );
                  })}
                </Group>
              );
            })}
          </div>
        )}
      </div>
      {seen ? (
        <JourneyPanel key={seen.id} of={seen} onClose={() => open(null)} onMove={move} />
      ) : null}
      {fresh && app.hr ? (
        <NewJourneyDialog
          kind={fresh === "departure" ? "departure" : "arrival"}
          personId={search.get("who")}
          onClose={() => open(null)}
          onDone={open}
        />
      ) : null}
    </Page>
  );
}

export const arrivalsPage = page(
  { name: "arrivals", path: "/arrivals", title: "Arrivals", access: "read" },
  inPeople(Arrivals),
);
