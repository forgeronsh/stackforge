// Asking people to read a page, saying that one has, and who has not yet.
import { CheckIcon } from "@forgeron/icons";
import { useAction, type ResultOf } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Progress } from "@stackforge/ui/marks";
import { DatePicker } from "@stackforge/ui/overlays";
import { useState } from "react";

import { Ico } from "../bits.tsx";
import { calendarDay } from "../dates.ts";
import { Face, useNames } from "../names.tsx";
import { SubjectMark, useSubjects, WhoPicker } from "../who.tsx";
import { useWiki } from "../wiki.tsx";
import type {
  askReading,
  listReadings,
  markRead,
  remindReaders,
  stopReading,
} from "../../../modules/readings/index.ts";

export type ReadingLine = ResultOf<typeof listReadings>[number];

export function ReadBar({ reading }: { reading: ReadingLine["reading"] }) {
  const wiki = useWiki();
  const names = useNames();
  const mark = useAction<typeof markRead>("readings.markRead");
  const who = names.first(reading.askedBy);
  return (
    <div className="k-readbar">
      <div>
        <Face id={reading.askedBy} />
        <span className="k-grow">
          <b>{who} asks you to read this page</b>
          {reading.dueOn ? (
            <span className="fg-faint"> by {calendarDay(reading.dueOn)}</span>
          ) : null}
        </span>
        <Button
          variant="primary"
          size="sm"
          disabled={mark.pending}
          onClick={() =>
            void wiki.attempt(
              () => mark.run({ page: reading.pageId }),
              `Thank you, ${who} can see it`,
            )
          }
        >
          <Ico i={CheckIcon} />I have read it
        </Button>
      </div>
    </div>
  );
}

export function AskToRead({ page, onClose }: { page: string; onClose: () => void }) {
  const wiki = useWiki();
  const subjects = useSubjects();
  const ask = useAction<typeof askReading>("readings.ask");
  const [subject, setSubject] = useState<string | null>(null);
  const [dueOn, setDueOn] = useState<string | null>(null);
  const send = async () => {
    if (subject === null) return;
    const done = `${subjects.name(subject)}: asked to read it`;
    if (await wiki.attempt(() => ask.run({ page, subject, dueOn }), done)) onClose();
  };
  return (
    <Dialog
      title="Ask people to read it"
      description="Each person confirms with one click. You see who has not."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={subject === null || ask.pending}
            onClick={() => void send()}
          >
            Send
          </Button>
        </>
      }
    >
      <div className="k-form">
        <div className="k-field">
          <span>Who</span>
          {subject === null ? (
            <WhoPicker groups autoFocus label="Everyone, a team, a person" onPick={setSubject} />
          ) : (
            <div className="k-acc">
              <SubjectMark subject={subject} />
              <span className="k-cut k-grow">{subjects.name(subject)}</span>
              <Button size="sm" variant="ghost" onClick={() => setSubject(null)}>
                Change
              </Button>
            </div>
          )}
        </div>
        <div className="k-field">
          <span>Before</span>
          <DatePicker
            clearable
            variant="field"
            label="Before"
            placeholder="When they can"
            value={dueOn}
            onChange={setDueOn}
          />
        </div>
      </div>
    </Dialog>
  );
}

/** For those who write the page: how far each reading has gone. */
export function ReadingProgress({ line }: { line: ReadingLine }) {
  const { reading, done, of, left } = line;
  const wiki = useWiki();
  const names = useNames();
  const subjects = useSubjects();
  const remind = useAction<typeof remindReaders>("readings.remind");
  const stop = useAction<typeof stopReading>("readings.stop");
  const name = subjects.name(reading.subject);
  return (
    <div className="k-prog">
      {of === null ? (
        <span>
          {name}: {done} so far
        </span>
      ) : (
        <Progress value={done} max={Math.max(of, 1)} label={`${name}: ${done} of ${of}`} />
      )}
      {left.length > 0 && left.length <= 8 ? (
        <span className="fg-faint">Not yet: {left.map(names.name).join(", ")}</span>
      ) : null}
      <span className="k-two">
        {of === null || done < of ? (
          <Button
            size="sm"
            disabled={remind.pending}
            onClick={() =>
              void wiki.attempt(
                () => remind.run({ reading: reading.id }),
                ({ reminded }) =>
                  `Reminder sent to ${reminded} ${reminded === 1 ? "person" : "people"}`,
              )
            }
          >
            Remind the others
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void wiki.attempt(() => stop.run({ reading: reading.id }), "Stopped")}
        >
          Stop asking
        </Button>
      </span>
    </div>
  );
}
