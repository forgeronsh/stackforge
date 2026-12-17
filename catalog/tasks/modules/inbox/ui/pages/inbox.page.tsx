// The inbox: what happened on the issues the person follows, newest first; opening a line marks
// it read, and read lines can be cleared at once.
import { Button, EmptyState } from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { Link, useAction, useQuery } from "@stackforge/sdk/pages";

import { Loading, Shell } from "../../../../shared/ui/shell.tsx";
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
      title={
        <>
          Inbox{" "}
          {inbox.data?.unread ? <span className="tk-count">{inbox.data.unread} unread</span> : null}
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
      <Loading error={inbox.error} loading={inbox.loading && !inbox.data} />
      {inbox.data && items.length === 0 ? (
        <div className="tk-pad">
          <EmptyState
            variant="hatch"
            title="All caught up"
            description="Assignments, mentions and changes on issues you follow land here."
          />
        </div>
      ) : null}
      {items.map((n) => (
        <div
          key={n.id}
          onClickCapture={() => {
            if (!n.readAt) void read.run({ ids: [n.id] }).catch(() => {});
          }}
        >
          <Link to={`/issues/${n.key}`} className="tk-row">
            <span className="tk-key" style={{ fontWeight: n.readAt ? 400 : 600 }}>
              {n.key}
            </span>
            <span className="tk-title" style={{ fontWeight: n.readAt ? 400 : 600 }}>
              {n.text}
            </span>
            <span className="tk-meta">{when(n.at)}</span>
          </Link>
        </div>
      ))}
    </Shell>
  );
}

export const inboxPage = page(
  { name: "inbox", path: "/inbox", title: "Inbox", access: "read" },
  Inbox,
);
