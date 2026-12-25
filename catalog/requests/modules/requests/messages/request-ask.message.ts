import { message, z } from "@stackforge/sdk";

/**
 * A request waits for the answer of someone, by mail only: the approval itself is already told
 * behind the bell, by the host.
 */
export const requestAsk = message(
  {
    name: "request-ask",
    description: "Someone asks for your approval.",
    payload: z.object({ title: z.string().max(200), body: z.string().max(1000) }),
  },
  {
    email: ({ title, body }) => ({
      subject: title,
      body: `${body}\n\nOpen Requests to see it and to answer.`,
    }),
  },
);
