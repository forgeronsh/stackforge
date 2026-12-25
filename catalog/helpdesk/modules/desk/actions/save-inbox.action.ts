import { action, domainError, z } from "@stackforge/sdk";

import { Inbox, type InboxRow } from "../domain/entities/inbox.entity.ts";

const Fields = Inbox.pick({ name: true, address: true, signature: true });

export const saveInbox = action(
  {
    name: "desk.saveInbox",
    description:
      "Add an inbox (Support, Billing), or change the one given by id: its name, the address customers answer to, the signature under each reply.",
    access: "admin",
    input: Fields.partial().extend({ id: z.string().optional() }),
    output: Inbox,
    cliArgs: ["name", "address"],
  },
  async ({ id, ...fields }, { inboxes, ids }) => {
    const all: InboxRow[] = await inboxes.list();
    const known = id === undefined ? undefined : await inboxes.get(id);
    const next = Inbox.create({
      signature: "",
      name: "",
      address: "",
      position: all.length,
      ...known,
      id: known?.id ?? ids.next("in"),
      ...fields,
    });
    if (all.some((i) => i.id !== next.id && i.name.toLowerCase() === next.name.toLowerCase()))
      throw domainError("CONFLICT", `There is already an inbox named ${next.name}.`);
    return known ? inboxes.update(next) : inboxes.insert(next);
  },
);
