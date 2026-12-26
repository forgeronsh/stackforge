// What happened on a record, the last first.
import {
  Award01Icon,
  CallIcon,
  Exchange01Icon,
  Mail01Icon,
  MailReply01Icon,
  Note01Icon,
  PlusIcon,
  UsersIcon,
  XIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Segmented } from "@stackforge/ui/controls";
import type { ReactNode } from "react";

import type { Entry } from "./api.ts";
import { whenText } from "./format.ts";
import { Face, ic } from "./parts.tsx";
import { useCrm } from "./store.tsx";

const ONLY = ["all", "mail", "talk", "note"] as const;
export type Only = (typeof ONLY)[number];
const LABELS: Record<Only, string> = { all: "All", mail: "Emails", talk: "Calls", note: "Notes" };

const ICON: Record<Entry["kind"], IconDefinition> = {
  in: Mail01Icon,
  out: Mail01Icon,
  call: CallIcon,
  meeting: UsersIcon,
  note: Note01Icon,
  change: Exchange01Icon,
  new: PlusIcon,
  won: Award01Icon,
  lost: XIcon,
};
const DID: Partial<Record<Entry["kind"], string>> = {
  in: "replied",
  out: "sent an email",
  call: "called",
  meeting: "met",
  note: "wrote a note",
  new: "created the deal",
  won: "won the deal",
};
const ISSUE: Record<NonNullable<Entry["mailIssue"]>, string> = {
  bounced: "The address does not exist, or refused this email.",
  complained: "The person marked this email as unwanted.",
  blocked: "This address no longer accepts emails from the CRM.",
  failed: "This email could not be sent.",
};

function sentence(entry: Entry): ReactNode {
  if (entry.kind === "lost") return `lost the deal${entry.body ? `: ${entry.body}` : ""}`;
  if (entry.kind === "change")
    return (
      <>
        moved the deal from {entry.fromStage} to <b>{entry.toStage}</b>
      </>
    );
  return DID[entry.kind];
}

function Line({
  entry,
  onReply,
}: {
  entry: Entry;
  onReply?: ((entry: Entry) => void) | undefined;
}) {
  const { who, setup, can } = useCrm();
  const talk = Boolean(entry.body) && entry.kind !== "lost";
  const name = entry.authorId === null ? (entry.from ?? "Someone") : who(entry.authorId)?.name;
  return (
    <article className={talk ? "c-ev c-ev-talk" : "c-ev"}>
      <span className="c-ev-f">
        {!talk ? (
          ic(ICON[entry.kind])
        ) : entry.authorId === null ? (
          <Avatar name={name ?? ""} size={20} />
        ) : (
          <Face id={entry.authorId} />
        )}
      </span>
      <div>
        <header>
          <b>{name}</b> {sentence(entry)}
          <time dateTime={entry.at}>{whenText(entry.at, setup.today)}</time>
        </header>
        {entry.title && talk ? <h4>{entry.title}</h4> : entry.title ? <p>{entry.title}</p> : null}
        {talk ? <p className="c-ev-body">{entry.body}</p> : null}
        {entry.unproven ? (
          <p className="c-late">This email may not come from the address it shows.</p>
        ) : null}
        {entry.mailIssue ? <p className="c-late">{ISSUE[entry.mailIssue]}</p> : null}
        {entry.waiting && onReply && can.write ? (
          <Button size="sm" onClick={() => onReply(entry)}>
            {ic(MailReply01Icon)}Reply
          </Button>
        ) : null}
      </div>
    </article>
  );
}

export function Activity(props: {
  entries: readonly Entry[];
  onReply?: (entry: Entry) => void;
  /** What is shown, when the person may choose. */
  only?: Only;
  onOnly?: (only: Only) => void;
  onMore?: (() => void) | undefined;
}) {
  const { entries, only = "all", onOnly } = props;
  return (
    <section className="c-sec">
      <h3>
        Activity
        {onOnly && (only !== "all" || entries.length > 3) ? (
          <span className="c-h-end">
            <Segmented
              label="Show"
              size="sm"
              value={only}
              onChange={(value) => onOnly(ONLY.find((o) => o === value) ?? "all")}
              options={ONLY.map((value) => ({ value, label: LABELS[value] }))}
            />
          </span>
        ) : null}
      </h3>
      {entries.length ? (
        <div className="c-tl">
          {entries.map((entry) => (
            <Line key={entry.id} entry={entry} onReply={props.onReply} />
          ))}
        </div>
      ) : (
        <p className="fg-faint">Nothing yet. What you write, send and log shows here.</p>
      )}
      {props.onMore ? (
        <Button size="sm" variant="ghost" className="c-add" onClick={props.onMore}>
          Show older activity
        </Button>
      ) : null}
    </section>
  );
}
