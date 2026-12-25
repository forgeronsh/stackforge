import { action, domainError, z } from "@stackforge/sdk";

import { SavedReply } from "../domain/entities/saved-reply.entity.ts";

export const saveReply = action(
  {
    name: "desk.saveReply",
    description:
      "Add a saved reply, or change the one given by id. {{first_name}} (the customer), {{agent_first_name}} and {{ticket}} are filled when it is used.",
    access: "write",
    input: z.object({
      id: z.string().optional(),
      name: SavedReply.shape.name.optional(),
      folder: SavedReply.shape.folder.optional(),
      text: SavedReply.shape.text.optional(),
    }),
    output: SavedReply,
    cliArgs: ["name", "text"],
  },
  async ({ id, ...fields }, { replies, ids }) => {
    if (id !== undefined)
      return replies.update(SavedReply.create({ ...(await replies.get(id)), ...fields }));
    const { name, text, folder = "" } = fields;
    if (name === undefined || text === undefined)
      throw domainError("INVALID_INPUT", "A saved reply has a name and a text.");
    return replies.insert(SavedReply.create({ id: ids.next("sr"), name, text, folder, uses: 0 }));
  },
);
