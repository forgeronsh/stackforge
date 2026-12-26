// One company: how it is served, its tickets, the people who write for it.
import { page } from "@stackforge/sdk";
import { Link, useAction, useParams } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { SelectMenu } from "@stackforge/ui/overlays";
import { PersonPicker } from "@stackforge/ui/pickers";
import { useState } from "react";

import { TYPE_NAMES } from "../../../../shared/facts.ts";
import { useDesk } from "../../../../shared/ui/desk.tsx";
import { Frame, inDesk } from "../../../../shared/ui/frame.tsx";
import { Due, Nothing, useNow, Waiting } from "../../../../shared/ui/parts.tsx";
import { peopleOptions } from "../../../../shared/ui/people.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { usePeople } from "../../../../shared/ui/use-people.ts";
import type { listTickets } from "../../queries/list-tickets.query.ts";
import type { ticketsByCustomer } from "../../queries/tickets-by-customer.query.ts";
import type { getCustomer, saveCustomer } from "../../../customers/index.ts";
import { CustomerDialog } from "../customer-dialog.tsx";
import { percent } from "./customers.page.tsx";

const LIVE = { live: "tickets" } as const;
const LATER = { waiting: "Waiting", snoozed: "Snoozed", solved: "Solved" } as const;

/** Every ticket of the customer: those to answer first, the solved ones last. */
function useTickets(customerId: string) {
  const read = (state: "open" | "waiting" | "snoozed" | "solved") => ({ customerId, state });
  const open = useRead<typeof listTickets>("tickets.list", read("open"), LIVE);
  const waiting = useRead<typeof listTickets>("tickets.list", read("waiting"), LIVE);
  const snoozed = useRead<typeof listTickets>("tickets.list", read("snoozed"), LIVE);
  const solved = useRead<typeof listTickets>("tickets.list", read("solved"), LIVE);
  const all = [open, waiting, snoozed, solved];
  return all.every((x) => x.data) ? all.flatMap((x) => x.data?.tickets ?? []) : undefined;
}

function CustomerPage() {
  const { id = "" } = useParams<{ id?: string }>();
  const desk = useDesk();
  const now = useNow();
  const [editing, setEditing] = useState(false);
  const { data, error } = useRead<typeof getCustomer>("customers.get", { id });
  const { data: figures } = useRead<typeof ticketsByCustomer>(
    "tickets.byCustomer",
    { customerId: id },
    LIVE,
  );
  const tickets = useTickets(id);
  const people = usePeople([data?.customer.managerId]);
  const { run } = useAction<typeof saveCustomer>("customers.save");
  const customer = data?.customer;
  const set = (values: { managerId?: string | null; type?: "key" | "standard" | "small" }) =>
    void desk.attempt(() => run({ id, ...values }));
  return (
    <Frame
      people={people}
      title={
        <>
          <Link to="/customers">Customers</Link>
          <b className="hd-cut">{customer?.name}</b>
        </>
      }
      actions={
        customer ? (
          <Button size="sm" onClick={() => setEditing(true)}>
            Edit
          </Button>
        ) : null
      }
    >
      {!customer ? (
        error ? (
          <Nothing title="No customer here" text="It may have been merged with another one." />
        ) : (
          <Waiting />
        )
      ) : (
        <div className="hd-page">
          <dl className="hd-figs">
            <div>
              <dt>Type</dt>
              <dd className="hd-pick">
                <SelectMenu
                  variant="chip"
                  label="Type"
                  value={customer.type}
                  onChange={(v) => {
                    if (v) set({ type: v as typeof customer.type });
                  }}
                  options={Object.entries(TYPE_NAMES).map(([value, label]) => ({ value, label }))}
                />
              </dd>
            </div>
            <div>
              <dt>Manager</dt>
              <dd className="hd-pick">
                <PersonPicker
                  label="Manager"
                  people={peopleOptions(people)}
                  me={desk.me}
                  noneLabel="Nobody yet"
                  value={customer.managerId}
                  onChange={(managerId) => set({ managerId })}
                />
              </dd>
            </div>
            <div>
              <dt>First reply within</dt>
              <dd>{desk.times?.reply[customer.type]}</dd>
            </div>
            {figures?.[0]?.onTime == null ? null : (
              <div>
                <dt>Replied on time</dt>
                <dd>{percent(figures[0].onTime)}</dd>
              </div>
            )}
          </dl>
          <section className="fg-sect">
            <h2 className="fg-b-h3">Tickets</h2>
            <div>
              {tickets?.map((t) => (
                <Link key={t.id} className="hd-item" to={`/all/${t.number}`}>
                  <span className="hd-cut">{t.subject}</span>
                  {t.state === "open" ? null : <span className="fg-faint">{LATER[t.state]}</span>}
                  <Due ticket={t} now={now} />
                </Link>
              ))}
              {tickets?.length === 0 ? (
                <p className="fg-muted">They have not written yet.</p>
              ) : null}
            </div>
          </section>
          {data.contacts.length ? (
            <section className="fg-sect">
              <h2 className="fg-b-h3">People</h2>
              <div>
                {data.contacts.map((c) => (
                  <span key={c.id} className="hd-item">
                    <Avatar name={c.name} size={20} />
                    <span className="hd-cut">{c.name}</span>
                    <span className="fg-faint">{c.email}</span>
                  </span>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
      {editing && customer ? (
        <CustomerDialog customer={customer} onClose={() => setEditing(false)} />
      ) : null}
    </Frame>
  );
}

export const customerPage = page(
  { name: "customer", path: "/customers/:id", title: "Customer", access: "read" },
  inDesk(CustomerPage),
);
