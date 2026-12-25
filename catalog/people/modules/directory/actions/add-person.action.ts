import { action } from "@stackforge/sdk";

import { Person, PersonFields } from "../domain/entities/person.entity.ts";

export const addPerson = action(
  {
    name: "directory.addPerson",
    description:
      "Add someone who already works here to the directory. For an arrival, use journeys.start.",
    access: "hr",
    input: PersonFields.partial().required({ name: true, startOn: true }),
    output: Person,
    cliArgs: ["name", "startOn"],
  },
  async (input, { org }) => {
    await org.checkManager("", input.managerId ?? null);
    return org.add({
      title: "",
      teamId: null,
      managerId: null,
      site: "",
      contract: "permanent",
      contractEndOn: null,
      workTime: null,
      ...input,
    });
  },
);
