import { message, z } from "@stackforge/sdk";

export const documentToRead = message(
  {
    name: "document-to-read",
    description: "Asks someone to read a document of the company.",
    payload: z.object({ name: z.string(), id: z.string() }),
  },
  {
    "in-app": ({ name, id }) => ({ title: `To read: ${name}`, link: `/documents?see=${id}` }),
  },
);
