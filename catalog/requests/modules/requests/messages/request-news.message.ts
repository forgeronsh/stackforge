import { message, z } from "@stackforge/sdk";

/** One piece of news about a request, by mail and behind the bell. */
export const requestNews = message(
  {
    name: "request.news",
    description: "A request waits for someone, was answered, sent back, commented, or is late.",
    payload: z.object({
      id: z.string(),
      title: z.string().max(200),
      body: z.string().max(1000),
    }),
  },
  {
    "in-app": ({ id, title, body }) => ({ title, body, link: `/r/${id}` }),
    email: ({ title, body }) => ({
      subject: title,
      body: `${body}\n\nOpen Requests to see it and to answer.`,
    }),
  },
);
