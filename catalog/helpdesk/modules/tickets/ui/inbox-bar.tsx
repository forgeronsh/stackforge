// The one header line of the inbox. Its cells sit on the columns under them.
import {
  AlarmClockIcon,
  ArrowLeft01Icon,
  LayoutListIcon,
  ListFilterIcon,
  PanelRightIcon,
  PlusIcon,
  TableIcon,
} from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { IconButton } from "@stackforge/ui/identity";
import { Tooltip } from "@stackforge/ui/tooltip";
import { usePresence } from "@stackforge/sdk/pages";

import { useDesk } from "../../../shared/ui/desk.tsx";
import { Views } from "../../../shared/ui/views.tsx";
import { SnoozeItems } from "./snooze-items.tsx";
import { TicketMenu } from "./ticket-menu.tsx";
import type { InboxModel, State } from "./use-inbox.ts";

const STATES: ReadonlyArray<{ value: State; label: string }> = [
  { value: "open", label: "Open" },
  { value: "waiting", label: "Waiting" },
  { value: "snoozed", label: "Snoozed" },
  { value: "solved", label: "Solved" },
];

/** Open, waiting, snoozed, solved: pills in the table, a menu in the narrow column. */
const States = ({ m, as }: { m: InboxModel; as?: "menu" }) => (
  <Views
    label="State"
    as={as}
    value={m.state}
    onChange={m.setState}
    options={STATES.map((s) => ({ ...s, count: m.counts?.[s.value] }))}
  />
);

function FilterMenu({ m }: { m: InboxModel }) {
  const { labels } = useDesk();
  const { filters: f, setFilters: set } = m;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<IconButton icon={ListFilterIcon} label="Filter" size="sm" />} />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuCheckboxItem
            checked={f.unread}
            onCheckedChange={(v) => set({ ...f, unread: v })}
          >
            Unread
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={f.key} onCheckedChange={(v) => set({ ...f, key: v })}>
            Key accounts
          </DropdownMenuCheckboxItem>
        </DropdownMenuGroup>
        {labels.length ? <DropdownMenuLabel>Label</DropdownMenuLabel> : null}
        {labels.map((l) => (
          <DropdownMenuCheckboxItem
            key={l.id}
            checked={f.labels.includes(l.id)}
            onCheckedChange={(v) =>
              set({
                ...f,
                labels: v ? [...f.labels, l.id] : f.labels.filter((x) => x !== l.id),
              })
            }
          >
            {l.name}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const LayoutKey = ({ m }: { m: InboxModel }) => (
  <IconButton
    className="hd-layout"
    icon={m.layout === "split" ? TableIcon : LayoutListIcon}
    label={m.layout === "split" ? "Show as a table" : "Show with the conversation"}
    size="sm"
    onClick={() => m.setLayout(m.layout === "split" ? "table" : "split")}
  />
);

/** Who else has this ticket open: two people never answer the same one without knowing. */
function AlsoHere({ ticketId }: { ticketId: string }) {
  const { me } = useDesk();
  const others = usePresence("ticket", ticketId).filter((x) => x.id !== me);
  return others.slice(0, 3).map((x) => (
    <Tooltip key={x.id} content={`${x.name ?? "Someone"} is reading this too`}>
      <span className="hd-here">
        <Avatar name={x.name ?? "Someone"} size={20} />
      </span>
    </Tooltip>
  ));
}

export function InboxBar({ m }: { m: InboxModel }) {
  const desk = useDesk();
  if (m.layout === "table")
    return (
      <div className="hd-bar-table">
        <h1 className="hd-title">{m.view.name}</h1>
        <States m={m} />
        <span className="fg-bar-end">
          <FilterMenu m={m} />
          <LayoutKey m={m} />
          <Button size="sm" variant="primary" onClick={() => desk.show("new")}>
            New ticket
          </Button>
        </span>
      </div>
    );
  return (
    <div className="hd-cols hd-bar">
      <div className="hd-bar-list">
        <h1 className="hd-title">{m.view.name}</h1>
        <States m={m} as="menu" />
        <span className="fg-bar-end">
          <FilterMenu m={m} />
          <LayoutKey m={m} />
          <IconButton
            icon={PlusIcon}
            label="New ticket (C)"
            size="sm"
            onClick={() => desk.show("new")}
          />
        </span>
      </div>
      <div className="hd-bar-conv">
        <IconButton
          className="hd-back"
          icon={ArrowLeft01Icon}
          label="Back to the list"
          size="sm"
          onClick={m.back}
        />
        <TicketBar m={m} />
      </div>
    </div>
  );
}

function TicketBar({ m }: { m: InboxModel }) {
  const { shown, ticket } = m;
  const about = ticket?.ticket ?? m.line;
  if (shown === null || !about) return null;
  const solved = about.state === "solved";
  return (
    <>
      <h2 className="hd-subject">{about.subject}</h2>
      <span className="fg-bar-end">
        <AlsoHere key={about.id} ticketId={about.id} />
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<IconButton icon={AlarmClockIcon} label="Snooze (S)" size="sm" />}
          />
          <DropdownMenuContent align="end">
            <SnoozeItems m={m} numbers={[shown]} />
          </DropdownMenuContent>
        </DropdownMenu>
        {ticket ? <TicketMenu m={m} ticket={ticket.ticket} /> : null}
        <Button size="sm" onClick={() => (solved ? m.reopen(shown) : m.solve([shown]))}>
          {solved ? "Reopen" : "Solve"}
        </Button>
        <IconButton
          icon={PanelRightIcon}
          label={m.panel ? "Hide the details" : "Show the details"}
          size="sm"
          aria-pressed={m.panel}
          onClick={() => m.setPanel(!m.panel)}
        />
      </span>
    </>
  );
}
