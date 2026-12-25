// What waits for the person, beside what each line asks: read, approve, check, answer.
import { AlertCircleIcon, ArrowLeft01Icon, CheckIcon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useAction, useLocation } from "@stackforge/sdk/pages";
import { NoteRow } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { Pills } from "@stackforge/ui/trame-marks";
import { useEffect, useState } from "react";

import { Ico, Loading, Nothing } from "../../../../shared/ui/bits.tsx";
import { ago, calendarDay } from "../../../../shared/ui/dates.ts";
import { useNames } from "../../../../shared/ui/names.tsx";
import { useKept } from "../../../../shared/ui/kept.ts";
import { Shell } from "../../../../shared/ui/shell.tsx";
import { inWiki, pathOf, titleOf, useWiki } from "../../../../shared/ui/wiki.tsx";
import type { settleNotices } from "../../actions/settle-notices.action.ts";
import type { listInbox } from "../../queries/list-inbox.query.ts";
import { Acts } from "../parts/acts.tsx";
import type { Line } from "../parts/line.ts";
import { Reader } from "../parts/reader.tsx";

const SAYS: Record<Line["kind"], string> = {
  read: "asks you to read it",
  approve: "asks you to publish it",
  verify: "Is it still right?",
  mention: "mentions you",
  reply: "answers you",
  comment: "comments it",
  access: "asks to open it",
  shared: "shares it with you",
  approved: "said yes, it is published",
  returned: "sends it back",
};

function InboxScreen() {
  const wiki = useWiki();
  const names = useNames();
  const { search } = useLocation();
  const [view, setView] = useState<"open" | "all">("open");
  const inbox = useKept<typeof listInbox>("inbox.list", { all: true }, { live: "pages" });
  const settle = useAction<typeof settleNotices>("inbox.done");
  const [picked, setPicked] = useState<string | null>(search.get("line"));
  // A line that is dealt with stays on screen until another one is chosen.
  const [last, setLast] = useState<Line | null>(null);
  const all = inbox.data ?? [];
  const listed = view === "open" ? all.filter((l) => !l.done || l.id === picked) : all;
  const found = all.find((l) => l.id === picked);
  const line = found ?? (last && last.id === picked ? { ...last, done: true } : undefined);
  const lines = line && !found ? [line, ...listed] : listed;

  useEffect(() => {
    if (found) setLast(found);
  }, [found]);
  const first = listed[0]?.id;
  useEffect(() => {
    // On a phone the list comes first.
    if (picked === null && first && window.innerWidth > 900) setPicked(first);
  }, [first, picked]);

  const says = (l: Line) =>
    l.kind === "verify" ? SAYS.verify : `${names.first(l.actorId)} ${SAYS[l.kind]}`;
  const told = all.filter((l) => !l.done && !/^(read|approve|verify):/.test(l.id));
  const clear = () => {
    const notices = told.map((l) => l.id);
    void wiki.attempt(
      () => settle.run({ notices }),
      "All marked as done",
      () => settle.run({ notices, on: false }),
    );
  };
  return (
    <Shell
      title={
        <>
          <b>Inbox</b>
          <Pills<"open" | "all">
            label="Shown"
            value={view}
            onChange={setView}
            options={[
              { value: "open", label: "To do" },
              { value: "all", label: "All" },
            ]}
          />
        </>
      }
      actions={
        told.length > 1 ? (
          <IconButton icon={CheckIcon} label="Mark all as done" size="sm" onClick={clear} />
        ) : null
      }
    >
      <div className="fg-ap-read" data-reading={line ? "" : undefined}>
        <div className="fg-ap-read-l">
          {inbox.data === undefined ? <Loading /> : null}
          {lines.map((l) => (
            <NoteRow
              key={l.id}
              open={l.id === picked}
              read={l.done}
              {...(l.actorId === null ? { icon: AlertCircleIcon } : { who: names.name(l.actorId) })}
              title={titleOf(l.page)}
              text={l.dueOn ? `${says(l)}, by ${calendarDay(l.dueOn)}` : says(l)}
              when={ago(l.at)}
              onOpen={() => setPicked(l.id)}
            />
          ))}
          {inbox.data && lines.length === 0 ? (
            <Nothing
              scene="tray"
              title="Nothing waits for you"
              text="What people ask you lands here."
            />
          ) : null}
        </div>
        <div className="fg-ap-read-r">
          {line ? (
            <>
              <div className="fg-ap-bar">
                <span className="fg-ap-only-phone">
                  <IconButton
                    icon={ArrowLeft01Icon}
                    label="Back to the list"
                    size="sm"
                    onClick={() => setPicked("")}
                  />
                </span>
                <span className="fg-faint">
                  {wiki.space(line.page.spaceId)?.space.name ?? "Private"}
                </span>
                <span className="fg-ap-end">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      navigate(pathOf(line.page.id) + (line.commentId ? "?comment=1" : ""))
                    }
                  >
                    Open the page
                  </Button>
                </span>
              </div>
              <Reader key={line.id} line={line} says={SAYS[line.kind]} />
              {line.done ? (
                <div className="k-act">
                  <span className="fg-faint">
                    <Ico i={CheckIcon} />
                    Done
                  </span>
                </div>
              ) : (
                <Acts key={`act ${line.id}`} line={line} />
              )}
            </>
          ) : lines.length > 0 ? (
            <Nothing
              scene="tray"
              title="Choose a line"
              text="It opens here, with what you can answer."
            />
          ) : null}
        </div>
      </div>
    </Shell>
  );
}

export const inboxPage = page(
  { name: "inbox", path: "/inbox", title: "Inbox", access: "read" },
  inWiki(InboxScreen),
);
