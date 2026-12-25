// The inbox: what happened on the issues the person follows, newest first; opening a line marks
// it read, and read lines can be cleared at once.
import { Button } from "@stackforge/ui/button";
import { Count } from "@stackforge/ui/trame-marks";
import { page } from "@stackforge/sdk";
import { Link, useAction, useQuery } from "@stackforge/sdk/pages";

import { Who } from "../../../../shared/ui/people.tsx";
import { Empty, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { archiveNotifications } from "../../actions/archive-notifications.action.ts";
import type { markRead } from "../../actions/mark-read.action.ts";
import type { listInbox } from "../../queries/list-inbox.query.ts";

const when = (at: string) =>
  new Date(at).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

function Inbox() {
  const inbox = useQuery<typeof listInbox>("inbox.list", {});
  const read = useAction<typeof markRead>("inbox.markRead");
  const clear = useAction<typeof archiveNotifications>("inbox.archive");
  const items = inbox.data?.items ?? [];
  return (
    <Shell
      flush
      people={items.map((n) => n.actorId)}
      {...(inbox.data?.unread ? { unread: inbox.data.unread } : {})}
      title={
        <>
          <b>Inbox</b>
          {inbox.data?.unread ? <Count value={inbox.data.unread} tone="ink" /> : null}
        </>
      }
      tools={
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={read.pending}
            onClick={() => void read.run({ all: true }).catch(() => {})}
          >
            Mark all read
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={clear.pending}
            onClick={() => void clear.run({ read: true }).catch(() => {})}
          >
            Clear read
          </Button>
        </>
      }
    >
      <div className="fg-list">
        <Loading error={inbox.error} loading={inbox.loading && !inbox.data} />
        {inbox.data && items.length === 0 ? (
          <Empty
            scene="done"
            title="All caught up"
            description="Assignments, mentions and changes on issues you follow land here."
          />
        ) : null}
        {items.length > 0 ? (
          <div className="fg-inbox-list">
            {items.map((n) => (
              <div
                key={n.id}
                onClickCapture={() => {
                  if (!n.readAt) void read.run({ ids: [n.id] }).catch(() => {});
                }}
              >
                <Link to={`/issues/${n.key}`} className="fg-ntf">
                  <Who id={n.actorId} size={20} />
                  <span className="fg-ntf-t">
                    {n.readAt ? null : <span className="fg-ntf-dot" aria-label="Unread" />}
                    <span>{n.text}</span>
                  </span>
                  <time>{when(n.at)}</time>
                  <span className="fg-ntf-s">{n.key}</span>
                </Link>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </Shell>
  );
}

export const inboxPage = page(
  { name: "inbox", path: "/inbox", title: "Inbox", access: "read" },
  Inbox,
);
