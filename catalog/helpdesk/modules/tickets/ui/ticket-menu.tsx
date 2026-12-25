// What is done now and then with a ticket, behind one key, and the dialogs it opens.
import { MoreHorizontalIcon } from "@forgeron/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { IconButton } from "@stackforge/ui/identity";
import { useLauncher } from "@stackforge/sdk/pages";
import { useState } from "react";

import { AddAnswer, CreateIssue, MergeTicket } from "./ticket-dialogs.tsx";
import type { InboxModel, Opened } from "./use-inbox.ts";

type Open = "answer" | "merge" | "issue" | null;

export function TicketMenu({ m, ticket }: { m: InboxModel; ticket: Opened["ticket"] }) {
  const [open, setOpen] = useState<Open>(null);
  const tasks = useLauncher()?.apps.some((app) => app.id === "tasks") ?? false;
  const close = () => setOpen(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<IconButton icon={MoreHorizontalIcon} label="More" size="sm" />}
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => m.unread(ticket.number)}>
            Mark as unread
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setOpen("answer")}>
            Add the customer's answer
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setOpen("merge")}>
            Merge into another ticket
          </DropdownMenuItem>
          {tasks && ticket.issue === null ? (
            <DropdownMenuItem onClick={() => setOpen("issue")}>
              Create an issue in Tasks
            </DropdownMenuItem>
          ) : null}
          {ticket.state === "solved" ? null : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => m.solve([ticket.number], true)}>
                Report as spam
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {open === "answer" ? <AddAnswer number={ticket.number} onClose={close} /> : null}
      {open === "merge" ? <MergeTicket m={m} number={ticket.number} onClose={close} /> : null}
      {open === "issue" ? <CreateIssue ticket={ticket} onClose={close} /> : null}
    </>
  );
}
