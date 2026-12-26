import { action, domainError, z } from "@stackforge/sdk";

import { Customer, type CustomerRow } from "../domain/entities/customer.entity.ts";

export const saveCustomer = action(
  {
    name: "customers.save",
    description:
      "Add a customer, or change the one given by id: its name, its type (key, standard, small: it decides how fast a reply is due), its manager, the domain of its addresses.",
    access: "write",
    input: z.object({
      id: z.string().optional(),
      name: Customer.shape.name.optional(),
      type: Customer.shape.type.optional(),
      managerId: Customer.shape.managerId.optional(),
      domain: Customer.shape.domain.optional(),
    }),
    output: Customer,
    cliArgs: ["name"],
  },
  async ({ id, ...fields }, { customers, ids }) => {
    const known: CustomerRow | undefined = id === undefined ? undefined : await customers.get(id);
    const name = fields.name ?? known?.name;
    if (name === undefined) throw domainError("INVALID_INPUT", "Give the customer a name.");
    const next = Customer.create({
      type: "standard",
      managerId: null,
      domain: null,
      ...known,
      ...fields,
      name,
      id: known?.id ?? ids.next("cu"),
    });
    const same: CustomerRow[] = await customers.list({ where: { name: { contains: next.name } } });
    if (same.some((c) => c.id !== next.id && c.name.toLowerCase() === next.name.toLowerCase()))
      throw domainError("CONFLICT", `${next.name} is already a customer.`);
    return known ? customers.update(next) : customers.insert(next);
  },
);
