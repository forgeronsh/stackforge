// The inbox: what happened on the issues the person follows, beside the issue it is about. A
// line is done with, or comes back later; both can be undone.
import { CheckmarkCircle02Icon, Clock01Icon, Tick02Icon, Timer01Icon } from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { EmptyView, NoteRow } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { Pills } from "@stackforge/ui/trame-marks";
import { page } from "@stackforge/sdk";
import { navigate, useAction } from "@stackforge/sdk/pages";
import { useContext, useState } from "react";

import { Detail, MoreOf } from "../../../../shared/ui/detail.tsx";
import { useShow } from "../../../../shared/ui/listed.tsx";
import { ago } from "../../../../shared/ui/model.ts";
import { Reader } from "../../../../shared/ui/patterns.tsx";
import { PeopleContext } from "../../../../shared/ui/people.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { Frame, inTasks, Loading } from "../../../../shared/ui/shell.tsx";
import { useTools } from "../../../../shared/ui/use-tools.ts";
import type { archiveNotifications } from "../../actions/archive-notifications.action.ts";
import type { markRead } from "../../actions/mark-read.action.ts";
import type { snoozeNotification } from "../../actions/snooze-notification.action.ts";
import type { listInbox } from "../../queries/list-inbox.query.ts";

const HOUR = 3_600_000;

/** When a line put aside comes back: in three hours, or at nine in the morning. */
function later(id: string): string {
  if (id === "today") return new Date(Date.now() + 3 * HOUR).toISOString();
  const morning = new Date();
  morning.setHours(9, 0, 0, 0);
  morning.setDate(morning.getDate() + (id === "tomorrow" ? 1 : (8 - morning.getDay()) % 7 || 7));
  return morning.toISOString();
}

function Notes(props: { chosen: string | null; onChoose: (id: string | null) => void }) {
  const { onChoose } = props;
  const [show] = useShow(["all", "unread"]);
  const people = useContext(PeopleContext);
  const tools = useTools();
  const [reading, setReading] = useState(false);
  const inbox = useRead<typeof listInbox>("inbox.list", { limit: 200 }, { live: "issues" });
  const read = useAction<typeof markRead>("inbox.markRead").run;
  const clear = useAction<typeof archiveNotifications>("inbox.archive").run;
  const snooze = useAction<typeof snoozeNotification>("inbox.snooze").run;

  const all = tools.shown(inbox.data?.items ?? []);
  // The line being read stays among the unread ones until the person goes to another.
  const notes = all.filter((n) => show === "all" || !n.readAt || n.id === props.chosen);
  const note = notes.find((n) => n.id === props.chosen) ?? notes[0];
  if (!inbox.data) return <Loading error={inbox.error} loading={inbox.loading} />;
  if (!note)
    return (
      <EmptyView
        scene="done"
        title={show === "all" ? "Inbox empty" : "Nothing unread"}
        text="What happens to the issues you follow comes here."
        action={<Button onClick={() => navigate("/")}>Go to My work</Button>}
      />
    );
  /** The next line takes the place of the one that leaves. */
  const leave = (work: () => Promise<unknown>, said: string, undo: () => Promise<unknown>) => {
    const at = notes.indexOf(note);
    onChoose((notes[at + 1] ?? notes[at - 1])?.id ?? null);
    setReading(false);
    tools.leave([note.id], work, said, undo);
  };
  return (
    <Reader
      title={note.key}
      reading={reading}
      onBack={() => setReading(false)}
      list={notes.map((n) => {
        const machine = n.kind === "slaAtRisk";
        return (
          <NoteRow
            key={n.id}
            {...(machine ? { icon: Timer01Icon } : { who: people.name(n.actorId) })}
            title={n.title}
            text={n.text}
            when={ago(n.at)}
            open={n.id === note.id}
            read={n.readAt !== null}
            warn={machine}
            onOpen={() => {
              onChoose(n.id);
              setReading(true);
              if (!n.readAt) read({ ids: [n.id] }).catch(tools.fail);
            }}
          />
        );
      })}
      actions={
        <>
          <ActionMenu
            label="Come back later"
            align="end"
            trigger={
              <Button size="sm" variant="ghost">
                <Icon icon={Clock01Icon} size={12} variant="mono" />
                Later
              </Button>
            }
            items={[
              { id: "today", label: "In three hours" },
              { id: "tomorrow", label: "Tomorrow morning" },
              { id: "week", label: "Monday morning" },
            ]}
            onSelect={(id) =>
              leave(
                () => snooze({ id: note.id, until: later(id) }),
                "It will come back",
                () => snooze({ id: note.id, until: null }),
              )
            }
          />
          <Button
            size="sm"
            onClick={() =>
              leave(
                () => clear({ ids: [note.id] }),
                "Removed from your inbox",
                () => clear({ ids: [note.id], restore: true }),
              )
            }
          >
            <Icon icon={Tick02Icon} size={12} variant="mono" />
            Done
          </Button>
          <MoreOf key={note.key} issueKey={note.key} />
        </>
      }
    >
      <Detail key={note.key} issueKey={note.key} onOpen={(key) => navigate(`/issues/${key}`)} />
    </Reader>
  );
}

function Inbox() {
  const [show, setShow] = useShow(["all", "unread"]);
  const [chosen, setChosen] = useState<string | null>(null);
  const inbox = useRead<typeof listInbox>("inbox.list", { limit: 200 }, { live: "issues" });
  const read = useAction<typeof markRead>("inbox.markRead").run;
  const tools = useTools();
  return (
    <Frame
      people={inbox.data?.items.map((n) => n.actorId) ?? []}
      title={
        <>
          <b>Inbox</b>
          <Pills
            label="Which lines"
            value={show}
            onChange={setShow}
            options={[
              { value: "all", label: "All" },
              { value: "unread", label: "Unread" },
            ]}
          />
        </>
      }
      actions={
        <IconButton
          icon={CheckmarkCircle02Icon}
          label="Mark all as read"
          size="sm"
          disabled={!inbox.data?.unread}
          onClick={() => {
            read({ all: true }).catch(tools.fail);
          }}
        />
      }
    >
      <Notes chosen={chosen} onChoose={setChosen} />
    </Frame>
  );
}

export const inboxPage = page(
  { name: "inbox", path: "/inbox", title: "Inbox", access: "read" },
  inTasks(Inbox),
);
