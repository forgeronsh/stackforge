import { Button } from "@stackforge/ui/button";
import { Segmented } from "@stackforge/ui/controls";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { useAction, type ResultOf } from "@stackforge/sdk/pages";
import { useState } from "react";

import { TYPE_NAMES } from "../../../shared/facts.ts";
import { useDesk } from "../../../shared/ui/desk.tsx";
import type { saveCustomer } from "../../customers/index.ts";

type Customer = ResultOf<typeof saveCustomer>;

interface Props {
  /** The customer to change; none adds one. */
  customer?: Customer;
  onClose: () => void;
  onSaved?: (customer: Customer) => void;
}

export function CustomerDialog({ customer, onClose, onSaved }: Props) {
  const desk = useDesk();
  const { run, pending } = useAction<typeof saveCustomer>("customers.save");
  const [name, setName] = useState(customer?.name ?? "");
  const [type, setType] = useState<Customer["type"]>(customer?.type ?? "standard");
  const [domain, setDomain] = useState(customer?.domain ?? "");
  const ready = name.trim() !== "" && !pending;
  const save = async () => {
    if (!ready) return;
    const saved = await desk.attempt(() =>
      run({
        ...(customer ? { id: customer.id } : {}),
        name,
        type,
        domain: domain.trim() || null,
      }),
    );
    if (!saved) return;
    onClose();
    onSaved?.(saved);
  };
  return (
    <Dialog
      title={customer ? "Edit the customer" : "New customer"}
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={!ready} onClick={() => void save()}>
          {customer ? "Save" : "Add"}
        </Button>
      }
    >
      <div className="hd-form">
        <Field label="Company">
          {(c) => (
            <Input
              {...c}
              data-autofocus=""
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label="Domain of their addresses" hint="Who writes from it joins this customer">
          {(c) => (
            <Input
              {...c}
              placeholder="company.com"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
            />
          )}
        </Field>
        <Segmented
          label="Type"
          value={type}
          onChange={(v) => setType(v as Customer["type"])}
          options={Object.entries(TYPE_NAMES).map(([value, label]) => ({ value, label }))}
        />
      </div>
    </Dialog>
  );
}
