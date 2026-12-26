// The bar held at the bottom of a request: the decision for the person it waits for, what the
// person who asked can do, or a task to do once it is approved.
import { MoreHorizontalIcon } from "@forgeron/icons";
import { navigate, useAction } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { Textarea } from "@stackforge/ui/form";
import { IconButton } from "@stackforge/ui/identity";
import { useEffect, useState, type ReactNode } from "react";

import { turnOf } from "../../../shared/flow/flow.ts";
import { useApp, usePeople } from "../../../shared/ui/app.tsx";
import { TimeLeft } from "../../../shared/ui/flow-view.tsx";
import { busy } from "../../../shared/ui/frame.tsx";
import { say, sayError } from "../../../shared/ui/notices.ts";
import type { decideRequest } from "../actions/decide-request.action.ts";
import type { remindApprovers } from "../actions/remind-approvers.action.ts";
import type { sendBack } from "../actions/send-back.action.ts";
import type { withdrawRequest } from "../actions/withdraw-request.action.ts";
import type { Found } from "./checks.tsx";
import { COMMENT_FIELD } from "./comments.tsx";
import { useAnswer } from "./use-answer.ts";

type Asked = Found["request"];
type Asking = "decline" | "back" | "limit";

const ASK: Record<
  Asking,
  { title: (name: string) => string; hint: string; go: string; quick: readonly string[] }
> = {
  decline: {
    title: () => "Why do you decline?",
    hint: "Your reason stays on the request.",
    go: "Decline",
    quick: ["Not in the budget", "Not now", "Already asked by someone else"],
  },
  back: {
    title: (name) => `What should ${name} change?`,
    hint: "It comes back to you once it is changed.",
    go: "Send back",
    quick: ["Add a quote", "Say why it is needed", "Choose other dates"],
  },
  limit: {
    title: () => "Approve, on what condition?",
    hint: "Everyone who opens the request sees it.",
    go: "Approve",
    quick: ["Up to this amount only", "Only this time"],
  },
};

function Bar({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="fg-decide rq-decide">
      <span className="fg-grow rq-turn">{title}</span>
      {children}
    </div>
  );
}

/** A reason, asked in the bar itself: the request stays in sight. */
function Reason(props: {
  kind: Asking;
  name: string;
  pending: boolean;
  cancel: () => void;
  go: (text: string) => void;
}) {
  const [note, setNote] = useState("");
  const ask = ASK[props.kind];
  const title = ask.title(props.name);
  return (
    <form
      className="fg-decide fg-decide-ask rq-decide"
      onSubmit={(e) => {
        e.preventDefault();
        if (note.trim()) props.go(note.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") props.cancel();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.requestSubmit();
      }}
    >
      <b>{title}</b>
      <span className="rq-quick">
        {ask.quick.map((q) => (
          <Button key={q} type="button" size="sm" onClick={() => setNote(q)}>
            {q}
          </Button>
        ))}
      </span>
      <Textarea
        rows={2}
        autoFocus
        maxLength={1000}
        aria-label={title}
        placeholder={ask.hint}
        value={note}
        onChange={(e) => setNote(e.currentTarget.value)}
      />
      <span className="fg-b-row">
        <Button type="button" size="sm" variant="ghost" onClick={props.cancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          variant={props.kind === "decline" ? "danger" : "primary"}
          disabled={!note.trim() || props.pending}
        >
          {ask.go}
        </Button>
      </span>
    </form>
  );
}

function Decide({ request, after }: { request: Asked; after: () => void }) {
  const { first } = usePeople();
  const [asking, setAsking] = useState<Asking | null>(null);
  const answers = useAnswer();
  const decide = useAction<typeof decideRequest>("requests.decide");
  const back = useAction<typeof sendBack>("requests.sendBack");
  const name = first(request.byId);
  const { id } = request;

  const approve = (comment?: string) => {
    answers.approve(`Approved. ${name} is told.`, [id], comment);
    after();
  };
  // No undo for these two: the words were written, and they leave at once.
  const refuse = async (kind: "decline" | "back", comment: string) => {
    try {
      if (kind === "decline") await decide.run({ id, approved: false, comment });
      else await back.run({ id, comment });
      say(kind === "decline" ? `Declined. ${name} gets your reason.` : `Sent back to ${name}.`);
      after();
    } catch (error) {
      sayError(error);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (busy(e) || asking) return;
      if (e.key === "a") approve();
      else if (e.key === "d") setAsking("decline");
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  if (asking)
    return (
      <Reason
        kind={asking}
        name={name}
        pending={decide.pending || back.pending}
        cancel={() => setAsking(null)}
        go={(text) => (asking === "limit" ? approve(text) : void refuse(asking, text))}
      />
    );
  return (
    <Bar
      title={
        <>
          <b>Your decision</b>
          <TimeLeft status={request.status} dueAt={request.dueAt} />
        </>
      }
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<IconButton icon={MoreHorizontalIcon} label="More answers" size="sm" />}
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setAsking("back")}>
            Send back for a change
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setAsking("limit")}>
            Approve on a condition
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => setTimeout(() => document.getElementById(COMMENT_FIELD)?.focus())}
          >
            Ask a question first
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button size="sm" kbd="D" onClick={() => setAsking("decline")}>
        Decline
      </Button>
      <Button size="sm" variant="primary" kbd="A" onClick={() => approve()}>
        Approve
      </Button>
    </Bar>
  );
}

function Task({ request, title, after }: { request: Asked; title: string; after: () => void }) {
  const { finish } = useAnswer();
  return (
    <Bar
      title={
        <>
          <b>Yours to do</b>
          <span className="fg-faint">{title}</span>
        </>
      }
    >
      <Button
        size="sm"
        variant="primary"
        onClick={() => {
          finish(`Done: ${title}.`, request.id);
          after();
        }}
      >
        Mark as done
      </Button>
    </Bar>
  );
}

/** What the person who asked can do. */
function Own({ request }: { request: Asked }) {
  const { first } = usePeople();
  const withdraw = useAction<typeof withdrawRequest>("requests.withdraw");
  const remind = useAction<typeof remindApprovers>("requests.remind");
  const { id } = request;
  const act = (run: () => Promise<unknown>, said: string) => () =>
    void run().then(() => say(said), sayError);
  const leave = (
    <Button
      size="sm"
      variant="ghost"
      disabled={withdraw.pending}
      onClick={act(() => withdraw.run({ id }), "Withdrawn. Nobody has to answer any more.")}
    >
      Withdraw
    </Button>
  );
  if (request.status === "sent-back") {
    const who = request.backById ? first(request.backById) : null;
    return (
      <Bar title={<b>{who ? `${who} asks for a change` : "A change is asked"}</b>}>
        {leave}
        <Button
          size="sm"
          variant="primary"
          onClick={() => navigate(`/new/${request.typeId}?from=${id}`)}
        >
          Edit and send again
        </Button>
      </Bar>
    );
  }
  if (request.status !== "waiting") return null;
  const who = request.waitingIds.map(first);
  return (
    <Bar
      title={
        <>
          <b>Waiting for {who.length > 2 ? `${who.length} people` : who.join(" or ")}</b>
          <TimeLeft status={request.status} dueAt={request.dueAt} />
        </>
      }
    >
      {leave}
      <Button
        size="sm"
        disabled={remind.pending}
        onClick={act(() => remind.run({ id }), "They are reminded.")}
      >
        Remind
      </Button>
    </Bar>
  );
}

/** The one bar of a request, for this person: none when there is nothing to do. */
export function DecideBar({ request, after }: { request: Asked; after: () => void }) {
  const { me } = useApp();
  const open = request.status === "waiting" || request.status === "doing";
  const lane = open ? turnOf(request.steps, me) : undefined;
  if (lane?.kind === "approval") return <Decide request={request} after={after} />;
  if (lane) return <Task request={request} title={lane.title} after={after} />;
  return request.byId === me ? <Own request={request} /> : null;
}
