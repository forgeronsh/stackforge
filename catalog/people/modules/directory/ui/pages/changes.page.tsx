// The changes of people's files that wait for their day.
import { Cancel01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { EmptyView, RowPick } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { DatePicker } from "@stackforge/ui/overlays";

import { Face, Group, Row } from "../../../../shared/ui/parts.tsx";
import { hrOnly } from "../../../../shared/ui/hr-only.tsx";
import { Page } from "../../../../shared/ui/shell.tsx";
import { inPeople } from "../../../../shared/ui/in-people.tsx";
import { useApp, useRun } from "../../../../shared/ui/store.tsx";
import { FIELD, long, month, said } from "../../../../shared/ui/words.ts";
import type { editChange } from "../../actions/edit-change.action.ts";

function Changes() {
  const app = useApp();
  const { run } = useRun<typeof editChange>("directory.editChange");
  const months = [...new Set(app.changes.map((change) => change.on.slice(0, 7)))];
  const name = (id: string) => app.people.get(id)?.name ?? "Someone who left";
  return (
    <Page
      title="Changes"
      actions={
        <Button size="sm" variant="primary" onClick={() => app.change({})}>
          Plan a change
        </Button>
      }
    >
      {app.changes.length === 0 ? (
        <EmptyView
          scene="done"
          title="Nothing planned"
          text="A change planned for later waits here until its day."
        />
      ) : (
        <div className="fg-ap-scroll">
          {months.map((key) => (
            <Group key={key} title={month(key)}>
              {app.changes
                .filter((change) => change.on.startsWith(key))
                .map((change) => (
                  <Row
                    key={change.id}
                    className="pp-dir"
                    lead={<Face id={change.personId} />}
                    title={name(change.personId)}
                    note={
                      <>
                        <span>{FIELD[change.field]}</span>
                        <span className="pp-w pp-long">
                          <s>{said(change.field, change.fromLabel)}</s>
                          {said(change.field, change.toLabel)}
                        </span>
                      </>
                    }
                    to={`/people/${change.personId}?tab=job`}
                    end={
                      <>
                        <RowPick>
                          <DatePicker
                            label={`Day for ${name(change.personId)}`}
                            today={app.today}
                            value={change.on}
                            onChange={(on) => {
                              if (on)
                                run({ id: change.id, on }, () => app.say(`Moved to ${long(on)}`));
                            }}
                          />
                        </RowPick>
                        <IconButton
                          icon={Cancel01Icon}
                          size="sm"
                          label={`Cancel the change of ${name(change.personId)}`}
                          onClick={() =>
                            run({ id: change.id, cancelled: true }, () =>
                              app.say("Cancelled", name(change.personId), () =>
                                run({ id: change.id, cancelled: false }),
                              ),
                            )
                          }
                        />
                      </>
                    }
                  />
                ))}
            </Group>
          ))}
        </div>
      )}
    </Page>
  );
}

export const changesPage = page(
  { name: "changes", path: "/changes", title: "Changes", access: "hr" },
  inPeople(hrOnly("Changes", Changes)),
);
