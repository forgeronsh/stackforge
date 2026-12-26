import { action } from "@stackforge/sdk";

import type { DirectoryApi } from "../../directory/index.ts";
import { Paper } from "../domain/entities/paper.entity.ts";
import { paperAdded } from "../messages/paper-added.message.ts";

export const addPaper = action(
  {
    name: "documents.addPaper",
    description: "Add a file already sent to the papers of someone. Only they and HR open it.",
    access: "hr",
    interfaces: ["web", "api"],
    input: Paper.omit({ id: true }),
    output: Paper,
  },
  async (input, { papers, shelf, ids, modules, person, notify }) => {
    await shelf.check(input.fileKey);
    const { memberId } = await (modules.directory as DirectoryApi).person(input.personId);
    const paper = await papers.insert({ ...input, id: ids.next("pa") });
    if (memberId !== null && memberId !== person.id)
      await notify(memberId, paperAdded, { name: paper.name });
    return paper;
  },
);
