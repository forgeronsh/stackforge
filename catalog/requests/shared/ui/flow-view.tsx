// What several pages draw: the mark of a type, the time left, a status, the approval flow.
import { Badge, type BadgeTone } from "@stackforge/ui/badge";
import { Icon } from "@stackforge/ui/icon";
import { Timeline, TimelineItem, TimelinePips } from "@stackforge/ui/timeline";

import { titleOf, type AfterValue, type LaneValue, type StepValue, WHO } from "../flow/flow.ts";
import { Face, Faces, usePeople } from "./app.tsx";
import { typeIcon } from "./icons.ts";
import { leftOf, when } from "./time.ts";

export type Status =
  | "draft"
  | "waiting"
  | "sent-back"
  | "doing"
  | "approved"
  | "declined"
  | "withdrawn";

export const TypeMark = ({ icon, size = 14 }: { icon: string; size?: number }) => (
  <span className="rq-mark" aria-hidden="true">
    <Icon icon={typeIcon(icon)} size={size} variant="mono" />
  </span>
);

export function TimeLeft({ status, dueAt }: { status: Status; dueAt: string | null }) {
  const left = status === "waiting" || status === "doing" ? leftOf(dueAt) : null;
  if (!left) return null;
  return (
    <span className="rq-left" data-tone={left.tone}>
      {left.text}
    </span>
  );
}

const STATUS: Record<Status, readonly [string, BadgeTone]> = {
  draft: ["Draft", "neutral"],
  waiting: ["In progress", "neutral"],
  "sent-back": ["Needs a change", "warning"],
  doing: ["Approved, being done", "success"],
  approved: ["Approved", "success"],
  declined: ["Declined", "danger"],
  withdrawn: ["Withdrawn", "neutral"],
};
export const statusName = (status: Status): string => STATUS[status][0];

export const StatusBadge = ({ status }: { status: Status }) => (
  <Badge variant="plain" tone={STATUS[status][1]} dot>
    {STATUS[status][0]}
  </Badge>
);

export const Pips = ({ steps }: { steps: readonly StepValue[] }) => (
  <TimelinePips states={steps.filter((s) => s.state !== "skipped").map((s) => s.state)} />
);

const NAMED = 3;

/** Who is asked, or who answered and what they said. */
function LaneLine({ lane, sent }: { lane: LaneValue; sent: boolean }) {
  const { name } = usePeople();
  const left = lane.people.filter((p) => !lane.answers.some((a) => a.by === p));
  const open = lane.state === "current" || lane.state === "todo";
  const names = left.length > NAMED ? [...left.slice(0, NAMED - 1)] : left;
  const more = left.length - names.length;
  const all = lane.need > 1;
  return (
    <>
      {lane.answers.map((a) => (
        <span key={a.by} className="rq-answer">
          <span className="rq-who">
            <Face id={a.by} size={18} />
            <span>
              {name(a.by)} <span className="fg-faint">{when(a.at)}</span>
            </span>
          </span>
          {a.note ? <q className="rq-quote">{a.note}</q> : null}
        </span>
      ))}
      {open && left.length > 0 ? (
        <span className="rq-who">
          {left.length > 1 ? <Faces ids={left} /> : <Face id={left[0]!} size={18} />}
          <span>
            {names.map(name).join(all ? ", " : " or ")}
            {more > 0 ? `${all ? ", " : " or "}${more} more` : ""}
          </span>
        </span>
      ) : null}
      {open && left.length === 0 ? <span className="rq-sub">Nobody yet</span> : null}
      {all && open ? <span className="rq-sub">Everyone must agree</span> : null}
      {lane.why && (lane.state !== "done" || !sent) ? (
        <span className="rq-sub">{lane.why}</span>
      ) : null}
    </>
  );
}

const LANE_SAID = {
  done: "approved",
  declined: "declined",
  current: "waiting",
  todo: "",
  skipped: "",
} as const;

export interface FlowProps {
  steps: readonly StepValue[];
  /** What follows the last yes. */
  after: readonly AfterValue[];
  /** Who sent it and when; a request that is still written has none. */
  sent?: { by: string; at: string } | undefined;
  /** The approvals are over: those who are told were told. */
  over?: boolean;
}

/** The approval flow, in the form, in the editor of a type and on a request. */
export function Flow({ steps, after, sent, over }: FlowProps) {
  const { name } = usePeople();
  const tells = after.filter((a) => a.kind === "tell");
  return (
    <Timeline compact className="rq-flow">
      {sent ? (
        <TimelineItem state="done" title="Sent">
          <span className="rq-who">
            <Face id={sent.by} size={18} />
            <span>
              {name(sent.by)} <span className="fg-faint">{when(sent.at)}</span>
            </span>
          </span>
        </TimelineItem>
      ) : null}
      {steps.map((step) => (
        <TimelineItem key={step.id} state={step.state} title={titleOf(step)}>
          {step.lanes.length === 1 ? (
            <LaneLine lane={step.lanes[0]!} sent={sent !== undefined} />
          ) : (
            step.lanes.map((lane) => (
              <span className="rq-lane" key={lane.id}>
                <span className="rq-lane-t">
                  {lane.title}
                  <span className="fg-faint">{LANE_SAID[lane.state]}</span>
                </span>
                <LaneLine lane={lane} sent={sent !== undefined} />
              </span>
            ))
          )}
        </TimelineItem>
      ))}
      {tells.length > 0 ? (
        <TimelineItem state={over ? "done" : "todo"} title="Then, by itself">
          {tells.map((t) => (
            <span className="rq-sub" key={t.id}>
              {WHO[t.who].title} {over ? "was" : "is"} told: {t.text}
            </span>
          ))}
        </TimelineItem>
      ) : null}
    </Timeline>
  );
}
