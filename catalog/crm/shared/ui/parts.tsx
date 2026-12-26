// The small pieces that the pages share: links, the marks of a record, empty views, dates.
import {
  Calendar01Icon,
  CallIcon,
  CheckmarkSquare01Icon,
  Mail01Icon,
  UsersIcon,
  XIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { Link } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge, type BadgeTone } from "@stackforge/ui/badge";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import type { BlueprintScene } from "@stackforge/ui/blueprint";
import { Icon } from "@stackforge/ui/icon";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import { ProgressRing } from "@stackforge/ui/trame-marks";
import type { ReactNode } from "react";

import type { Company, Deal, Stage, Step } from "./api.ts";
import { dayText } from "./format.ts";
import { useCrm } from "./store.tsx";

export const ic = (icon: IconDefinition) => <Icon icon={icon} size={12} variant="mono" />;

/** The words of a button, left out on a phone. */
export const Word = ({ children }: { children: ReactNode }) => (
  <span className="fg-ap-word">{children}</span>
);

/** A link inside a row that opens something else. */
export const Go = (props: { to: string; className?: string; children: ReactNode }) => (
  <span className="c-go" onClick={(event) => event.stopPropagation()}>
    <Link to={props.to} className={props.className ?? "c-link"}>
      {props.children}
    </Link>
  </span>
);

export const Nothing = (props: {
  scene?: BlueprintScene;
  title: string;
  text: string;
  action?: ReactNode;
}) => (
  <EmptyView
    scene={props.scene ?? "search"}
    title={props.title}
    text={props.text}
    action={props.action}
  />
);

/** While the first answer comes, or when it did not. */
export function Wait({ error }: { error?: Error | undefined }) {
  if (error) return <Nothing scene="lost" title="This page did not load" text={error.message} />;
  return (
    <div className="fg-ws-wait">
      <PixelLoader label="Loading" />
    </div>
  );
}

/** A stage: how far it is, drawn. */
export function StageMark({ stage }: { stage: Pick<Stage, "end" | "odds"> }) {
  if (stage.end === "lost")
    return (
      <span className="c-lost" aria-hidden="true">
        {ic(XIcon)}
      </span>
    );
  const tone = stage.end === "won" ? "success" : "ink";
  return <ProgressRing value={stage.odds} max={100} size="sm" tone={tone} />;
}

const TONES: Record<Company["type"], BadgeTone> = {
  Customer: "success",
  Prospect: "info",
  Supplier: "neutral",
  Partner: "violet",
};
export const TypeBadge = ({ type }: { type: Company["type"] }) => (
  <Badge variant="plain" dot tone={TONES[type]}>
    {type}
  </Badge>
);
export const TypeDot = ({ type }: { type: Company["type"] }) => (
  <Badge variant="plain" dot tone={TONES[type]} className="c-dot">
    {""}
  </Badge>
);

/** A colleague's face; an empty mark for nobody. */
export function Face({ id, size = 20 }: { id: string | null; size?: number }) {
  const person = useCrm().who(id);
  if (person === null) return <Avatar name="" variant="empty" size={size} title="Nobody" />;
  return (
    <Avatar
      name={person.name}
      size={size}
      title={person.name}
      {...(person.src ? { src: person.src } : {})}
    />
  );
}

export const STEP_ICON: Record<Step["kind"], IconDefinition> = {
  call: CallIcon,
  email: Mail01Icon,
  meeting: UsersIcon,
  todo: CheckmarkSquare01Icon,
};

export function Due({ day, icon }: { day: string | null; icon?: boolean }) {
  const { today } = useCrm().setup;
  const late = day !== null && day < today ? " c-late" : day === today ? " c-now" : "";
  return (
    <span className={`c-due${late}`}>
      {icon ? ic(Calendar01Icon) : null}
      {dayText(day, today)}
    </span>
  );
}

/** When a deal should close, or that it is not moving, or when it ended. */
export function When({ deal }: { deal: Deal }) {
  const { setup, stage } = useCrm();
  if (stage(deal.stageId)?.end)
    return <span className="c-due">{dayText(deal.closedOn, setup.today)}</span>;
  if (deal.stalled) return <span className="c-stall">Idle {deal.days} days</span>;
  return <Due day={deal.closeOn} />;
}
