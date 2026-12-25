// The companies that write: who waits, who is answered in time, who looks after them.
import { page } from "@stackforge/sdk";
import { Link, navigate } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { SearchBox } from "@stackforge/ui/identity";
import { useState } from "react";

import { TYPE_NAMES } from "../../../../shared/facts.ts";
import { Frame, inDesk } from "../../../../shared/ui/frame.tsx";
import { Nothing, useNow, Waiting } from "../../../../shared/ui/parts.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { since } from "../../../../shared/ui/time.ts";
import { usePeople } from "../../../../shared/ui/use-people.ts";
import { Views } from "../../../../shared/ui/views.tsx";
import type { ticketsByCustomer } from "../../queries/tickets-by-customer.query.ts";
import type { listCustomers } from "../../../customers/index.ts";
import { CustomerDialog } from "../customer-dialog.tsx";

const TYPES = [
  { value: "all", label: "All" },
  { value: "key", label: "Key accounts" },
  { value: "standard", label: "Standard" },
  { value: "small", label: "Small" },
] as const;
type Type = (typeof TYPES)[number]["value"];

export const percent = (share: number | null): string =>
  share === null ? "" : `${Math.round(share * 100)}%`;

function Customers() {
  const now = useNow();
  const [type, setType] = useState<Type>("all");
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const { data: all, error } = useRead<typeof listCustomers>("customers.list", {});
  const { data: figures = [] } = useRead<typeof ticketsByCustomer>(
    "tickets.byCustomer",
    {},
    { live: "tickets" },
  );
  const people = usePeople(all?.map((c) => c.managerId));
  const figuresOf = new Map(figures.map((f) => [f.customerId, f]));
  const words = search.trim().toLowerCase();
  const rows = (all ?? []).filter(
    (c) => (type === "all" || c.type === type) && c.name.toLowerCase().includes(words),
  );
  return (
    <Frame
      people={people}
      title={
        <>
          <h1 className="hd-title">Customers</h1>
          <Views label="Type of customer" value={type} onChange={setType} options={TYPES} />
        </>
      }
      actions={
        <>
          {all && all.length > 12 ? (
            <SearchBox
              className="hd-search"
              aria-label="Find a customer"
              placeholder="Find a customer"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          ) : null}
          <Button size="sm" onClick={() => setAdding(true)}>
            New customer
          </Button>
        </>
      }
    >
      {!all ? (
        <Waiting error={error} />
      ) : rows.length === 0 ? (
        <Nothing
          scene={all.length ? "search" : "tray"}
          title={all.length ? "No customer here" : "No customer yet"}
          text={
            all.length
              ? "Look at another type, or search another name."
              : "They are added by themselves when they write from their company's address."
          }
        />
      ) : (
        <div className="hd-table">
          <div className="hd-crow hd-crow-h" aria-hidden="true">
            <span>Company</span>
            <span>Type</span>
            <span>Open</span>
            <span>Tickets</span>
            <span>On time</span>
            <span>Manager</span>
            <span>Last message</span>
          </div>
          {rows.map((c) => {
            const f = figuresOf.get(c.id);
            return (
              <Link key={c.id} className="hd-crow" to={`/customers/${c.id}`}>
                <span>
                  <Avatar name={c.name} size={20} />
                  <b className="hd-cut">{c.name}</b>
                </span>
                <span>{TYPE_NAMES[c.type]}</span>
                <span>{f?.open || ""}</span>
                <span>{f?.total || ""}</span>
                <span>{percent(f?.onTime ?? null)}</span>
                <span className="hd-cut">{c.managerId ? people.name(c.managerId) : ""}</span>
                <span>{f?.lastAt ? since(new Date(f.lastAt), now) : ""}</span>
              </Link>
            );
          })}
        </div>
      )}
      {adding ? (
        <CustomerDialog
          onClose={() => setAdding(false)}
          onSaved={(c) => navigate(`/customers/${c.id}`)}
        />
      ) : null}
    </Frame>
  );
}

export const customersPage = page(
  { name: "customers", path: "/customers", title: "Customers", access: "read" },
  inDesk(Customers),
);
