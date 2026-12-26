// The small pieces several pages of Helpdesk draw the same way.
import { ArrowRight01Icon } from "@forgeron/icons";
import { Blueprint, type BlueprintScene } from "@stackforge/ui/blueprint";
import { Icon } from "@stackforge/ui/icon";
import { PixelLoader } from "@stackforge/ui/pixel-loader";
import { useEffect, useState, type ReactNode } from "react";

import { left, since } from "./time.ts";

/** The hour, moving: the time left to answer counts down on screen. */
export function useNow(every = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

interface DueProps {
  ticket: { state: string; replyDue: string | null; lastAt: string };
  now: Date;
}

/** The time left to answer: quiet, amber within the hour, red once late. */
export function Due({ ticket, now }: DueProps) {
  if (ticket.state !== "open" || ticket.replyDue === null)
    return <span className="hd-when">{since(new Date(ticket.lastAt), now)}</span>;
  const { text, haste } = left(new Date(ticket.replyDue), now);
  return (
    <span className="hd-when" data-state={haste} title="Time left to reply">
      {text}
    </span>
  );
}

interface FoldProps {
  title: string;
  count?: number;
  open?: boolean;
  children: ReactNode;
}

export function Fold({ title, count, open = false, children }: FoldProps) {
  const [on, setOn] = useState(open);
  return (
    <section className="hd-fold">
      <button type="button" aria-expanded={on} onClick={() => setOn(!on)}>
        {title}
        {count ? <span className="fg-faint">{count}</span> : null}
        <Icon icon={ArrowRight01Icon} size={12} variant="mono" />
      </button>
      {on ? <div>{children}</div> : null}
    </section>
  );
}

interface NothingProps {
  scene?: BlueprintScene;
  title: string;
  text: string;
  children?: ReactNode;
}

export function Nothing({ scene = "lost", title, text, children }: NothingProps) {
  return (
    <div className="ap-empty">
      <Blueprint scene={scene} />
      <b>{title}</b>
      <p>{text}</p>
      {children}
    </div>
  );
}

/** What a page shows while its data comes, or when it could not come. */
export function Waiting({ error }: { error?: Error | undefined }) {
  return (
    <div className="ap-empty">
      {error ? <p>{error.message}</p> : <PixelLoader label="Loading" />}
    </div>
  );
}
