// The comments, each beside the words it is about, or all in the panel.
import { CheckIcon, Delete02Icon, MoreIcon, Redo02Icon } from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { ago } from "../dates.ts";
import { Face, useNames } from "../names.tsx";
import { CommentBox, Said } from "../comment-box.tsx";
import { DRAFT, type Thread, type Threads } from "./threads.ts";

interface Rights {
  /** May answer and settle. */
  comment: boolean;
  /** May delete what others said. */
  govern: boolean;
}

function Card(props: { thread: Thread; threads: Threads; can: Rights; quote?: boolean }) {
  const { thread, threads, can, quote } = props;
  const names = useNames();
  const settled = thread.settledAt !== null;
  const on = threads.focus === thread.id;
  return (
    <div
      className="k-thread"
      data-on={on || undefined}
      data-done={settled || undefined}
      onClick={() => threads.setFocus(thread.id)}
    >
      {quote && thread.quote ? <q>{thread.quote}</q> : null}
      {[thread, ...thread.answers].map((said, i) => {
        const mine = said.authorId === names.me || can.govern;
        return (
          <div key={said.id} className="k-msg">
            <Face id={said.authorId} />
            <div>
              <span className="k-msg-h">
                <b>{names.name(said.authorId)}</b>
                <span className="fg-faint">{ago(said.at)}</span>
                <span className="k-msg-e">
                  {i === 0 && can.comment ? (
                    <IconButton
                      icon={settled ? Redo02Icon : CheckIcon}
                      label={settled ? "Open again" : "Mark as settled"}
                      size="sm"
                      onClick={(event) => {
                        event.stopPropagation();
                        threads.settle(thread, !settled);
                      }}
                    />
                  ) : null}
                  {mine ? (
                    <ActionMenu
                      align="end"
                      label="Comment"
                      trigger={<IconButton icon={MoreIcon} label="More" size="sm" />}
                      onSelect={() => threads.remove(said.id)}
                      items={[{ id: "delete", label: "Delete", icon: Delete02Icon, danger: true }]}
                    />
                  ) : null}
                </span>
              </span>
              <p>
                <Said body={said.body} />
              </p>
            </div>
          </div>
        );
      })}
      {on && !settled && can.comment ? (
        <CommentBox label="Reply" onSend={(body) => threads.send(thread.id, body)} />
      ) : null}
    </div>
  );
}

const Draft = ({ threads, quote }: { threads: Threads; quote?: boolean }) => (
  <div className="k-thread" data-on="">
    {quote ? <q>{threads.draft}</q> : null}
    <CommentBox
      autoFocus
      rows={2}
      label="Write a comment"
      onCancel={threads.drop}
      onSend={(body) => threads.send(DRAFT, body)}
    />
  </div>
);

/** The open comments, each as high as its words; one that would cover another goes under it. */
export function Margin(props: {
  threads: Threads;
  can: Rights;
  sheet: RefObject<HTMLDivElement | null>;
}) {
  const { threads, can, sheet } = props;
  const box = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const root = sheet.current;
    const cards = [...(box.current?.children ?? [])] as HTMLElement[];
    if (!root) return;
    const top = root.getBoundingClientRect().top;
    const wanted = cards
      .map((card) => {
        const words = root.querySelector(`[data-comment="${CSS.escape(card.dataset.for ?? "")}"]`);
        return { card, y: (words?.getBoundingClientRect().top ?? top) - top - 6 };
      })
      .sort((a, b) => a.y - b.y);
    let least = 0;
    for (const { card, y } of wanted) {
      const at = Math.max(y, least);
      card.style.transform = `translateY(${Math.round(at)}px)`;
      least = at + card.offsetHeight + 8;
    }
  }, [sheet]);
  useLayoutEffect(place);
  useEffect(() => {
    const watch = new ResizeObserver(place);
    if (sheet.current) watch.observe(sheet.current);
    for (const card of box.current?.children ?? []) watch.observe(card);
    return () => watch.disconnect();
  }, [place, threads.open.length, threads.draft]);
  return (
    <div className="k-margin" ref={box}>
      {threads.open
        .filter((t) => threads.placed(t.id))
        .map((t) => (
          <div key={t.id} data-for={t.id}>
            <Card thread={t} threads={threads} can={can} />
          </div>
        ))}
      {threads.draft === null ? null : (
        <div data-for={DRAFT}>
          <Draft threads={threads} />
        </div>
      )}
    </div>
  );
}

export function CommentsPanel({ threads, can }: { threads: Threads; can: Rights }) {
  const [settled, setSettled] = useState(false);
  const { open } = threads;
  const none = open.length === 0 && threads.draft === null;
  return (
    <div className="k-panel-b">
      {threads.draft === null ? null : <Draft threads={threads} quote />}
      {none ? (
        <p className="k-help">
          {can.comment
            ? "No open comment. Select some words to comment them, or write below."
            : "No open comment."}
        </p>
      ) : null}
      {open.map((t) => (
        <Card key={t.id} thread={t} threads={threads} can={can} quote />
      ))}
      {settled
        ? threads.settled.map((t) => (
            <Card key={t.id} thread={t} threads={threads} can={can} quote />
          ))
        : null}
      {threads.settled.length > 0 ? (
        <Button size="sm" variant="ghost" className="k-self" onClick={() => setSettled(!settled)}>
          {settled ? "Hide settled" : `Show settled (${threads.settled.length})`}
        </Button>
      ) : null}
      {can.comment ? (
        <div className="k-foot">
          <CommentBox
            rows={2}
            label="Comment on the whole page"
            onSend={(body) => threads.send(null, body)}
          />
        </div>
      ) : null}
    </div>
  );
}
