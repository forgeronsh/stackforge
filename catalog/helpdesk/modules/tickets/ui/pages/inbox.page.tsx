// The queues: /my, /unassigned, /all and one per inbox. The ticket on screen is in the address:
// /my/2291.
import { page } from "@stackforge/sdk";
import { useLocation, useParams } from "@stackforge/sdk/pages";

import { useDesk } from "../../../../shared/ui/desk.tsx";
import { Frame, inDesk } from "../../../../shared/ui/frame.tsx";
import { Nothing, Waiting } from "../../../../shared/ui/parts.tsx";
import { usePeople } from "../../../../shared/ui/use-people.ts";
import { FirstInbox } from "../first-inbox.tsx";
import { InboxBar } from "../inbox-bar.tsx";
import { Inbox } from "../inbox.tsx";
import { useInbox, type View } from "../use-inbox.ts";

const OURS: readonly View[] = [
  { place: "my", name: "My tickets", only: { assignee: "me" } },
  { place: "unassigned", name: "Unassigned", only: { assignee: "none" } },
  { place: "all", name: "All tickets", only: {} },
];

const plain = (text: string) => <h1 className="hd-title">{text}</h1>;

function InboxPage() {
  const desk = useDesk();
  const { pathname } = useLocation();
  const params = useParams<{ view?: string; ticket?: string }>();
  const place = params.view ?? "my";
  const inbox = desk.inboxes.find((x) => x.place === place);
  const view =
    OURS.find((v) => v.place === place) ??
    (inbox ? { place, name: inbox.name, only: { inboxId: inbox.id } } : undefined);
  const nobody = usePeople();
  if (!desk.ready || desk.inboxes.length === 0 || !view)
    return (
      <Frame title={plain("Helpdesk")} people={nobody}>
        {!desk.ready ? (
          <Waiting error={desk.error} />
        ) : desk.inboxes.length === 0 ? (
          <FirstInbox />
        ) : (
          <Nothing title="Nothing here" text={`There is no page at ${pathname}.`} />
        )}
      </Frame>
    );
  const number = Number(params.ticket ?? "");
  return <Queues key={place} view={view} wanted={number > 0 ? number : null} />;
}

function Queues({ view, wanted }: { view: View; wanted: number | null }) {
  const m = useInbox(view, wanted);
  const people = usePeople([
    ...m.list.map((t) => t.assigneeId),
    m.ticket?.ticket.assigneeId,
    m.ticket?.customer?.managerId,
    ...(m.ticket?.messages.flatMap((x) => [x.authorId, x.side?.personId]) ?? []),
  ]);
  return (
    <Frame
      className="hd-is-inbox"
      bodyClassName={`hd-body${m.reading && m.layout === "split" ? " hd-open" : ""}`}
      title={<InboxBar m={m} />}
      people={people}
    >
      <Inbox m={m} />
    </Frame>
  );
}

/** One component for the two addresses: opening a ticket keeps the queue as it is. */
const Page = inDesk(InboxPage);

export const inboxPage = page(
  { name: "inbox", path: "/:view", title: "Helpdesk", access: "read" },
  Page,
);
export const ticketPage = page(
  { name: "ticket", path: "/:view/:ticket", title: "Helpdesk", access: "read" },
  Page,
);
