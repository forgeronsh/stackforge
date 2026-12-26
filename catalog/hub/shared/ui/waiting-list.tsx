// "Waiting for you" on the home page: one line for each approval, answered in one click,
// or signed on the Organization's page when a yes takes a passkey.
import { AppMark } from "@stackforge/ui/blocks/workspace";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Textarea } from "@stackforge/ui/form";
import { useToast } from "@stackforge/ui/overlays";
import { useState } from "react";

import {
  detailOf,
  dueOf,
  keyOf,
  useWaiting,
  type WaitingItem,
  type WaitingState,
} from "./waiting.ts";

/** How long an approval can be undone. */
const UNDO_MS = 6000;
/** The lines shown before "Show more". */
const MOST = 5;

/** The list of the person, whose refusals show as toasts: used under the frame's toaster. */
export function useWaitingWithToasts(): WaitingState {
  const toast = useToast();
  return useWaiting((message) =>
    toast.add({ title: "Not taken", description: message, type: "danger" }),
  );
}

function WaitingRow(props: { item: WaitingItem; hold: WaitingState["hold"] }) {
  const { item, hold } = props;
  const toast = useToast();
  const [declining, setDeclining] = useState(false);
  const [comment, setComment] = useState("");
  const due = dueOf(item.until, Date.now() / 1000);
  const first = item.by?.name?.split(/\s+/)[0];

  const approve = () => {
    const held = hold(item, { approved: true });
    const id = toast.add({
      title: "Approved",
      description: item.title,
      type: "success",
      timeout: UNDO_MS,
      onClose: held.send,
      actionProps: {
        children: "Undo",
        onClick: () => {
          held.undo();
          toast.close(id);
        },
      },
    });
  };
  // The dialog was the second look: sent at once.
  const decline = () => {
    const word = comment.trim();
    hold(item, { approved: false, ...(word ? { comment: word } : {}) }).send();
    toast.add({ title: "Declined", type: "success" });
  };

  return (
    <li className="hub-wait">
      <a href={item.url} className="hub-wait-a">
        <AppMark app={{ name: item.appName, icon: item.icon }} size={24} />
        <span className="hub-app-t">
          <b>{item.title}</b>
          <span>{detailOf(item)}</span>
        </span>
      </a>
      <span className="hub-wait-b">
        <Button size="sm" variant="ghost" onClick={() => setDeclining(true)}>
          Decline
        </Button>
        {item.signAt ? (
          <Button size="sm" href={item.signAt}>
            Sign
          </Button>
        ) : (
          <Button size="sm" onClick={approve}>
            Approve
          </Button>
        )}
      </span>
      <span className="hub-due" data-late={due.late || undefined}>
        {due.text}
      </span>
      {declining ? (
        <Dialog
          title="Decline this request?"
          description={item.title}
          onClose={() => setDeclining(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeclining(false)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={decline}>
                Decline
              </Button>
            </>
          }
        >
          <Field label={first ? `A word for ${first}` : "A word with it"} hint="Optional.">
            {(control) => (
              <Textarea
                {...control}
                rows={3}
                placeholder="Why not, or what to change"
                value={comment}
                onChange={(event) => setComment(event.currentTarget.value)}
              />
            )}
          </Field>
        </Dialog>
      ) : null}
    </li>
  );
}

/** The section; nothing at all when nothing waits. */
export function WaitingList(props: { state: WaitingState }) {
  const { items, error, reload, hold } = props.state;
  const [all, setAll] = useState(false);
  if (error && !items)
    return (
      <section>
        <h2 className="hub-h">Waiting for you</h2>
        <p className="hub-failed">
          This list could not load. Your apps still work.
          <Button size="sm" onClick={reload}>
            Try again
          </Button>
        </p>
      </section>
    );
  if (!items?.length) return null;
  const shown = all ? items : items.slice(0, MOST);
  return (
    <section>
      <h2 className="hub-h">Waiting for you</h2>
      <ul className="hub-list">
        {shown.map((item) => (
          <WaitingRow key={keyOf(item)} item={item} hold={hold} />
        ))}
      </ul>
      {items.length > shown.length ? (
        <Button variant="ghost" size="sm" className="hub-wait-more" onClick={() => setAll(true)}>
          Show {items.length - shown.length} more
        </Button>
      ) : null}
    </section>
  );
}
