import { message, z } from "@stackforge/sdk";

/** What a person hears about a ticket: it is theirs now, someone calls them in, it waits. */
export const ticketTold = message(
  {
    name: "ticket-told",
    description: "Something about a ticket asks for this person.",
    payload: z.object({ number: z.number(), title: z.string(), body: z.string() }),
  },
  {
    "in-app": ({ number, title, body }) => ({
      title: title.slice(0, 200),
      body: body.slice(0, 300),
      link: `/all/${number}`,
    }),
  },
);
