import { message, z } from "@stackforge/sdk";

export const paperAdded = message(
  {
    name: "paper-added",
    description: "Told to a person when HR adds a paper to their documents.",
    payload: z.object({ name: z.string() }),
  },
  {
    "in-app": ({ name }) => ({
      title: `New in your documents: ${name}`,
      link: "/documents?view=mine",
    }),
  },
);
