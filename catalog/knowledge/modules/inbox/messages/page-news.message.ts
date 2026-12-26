import { message, z } from "@stackforge/sdk";

export const pageNews = message(
  {
    name: "page-news",
    description: "Someone mentions the person, answers them, shares a page or decides on one.",
    payload: z.object({ line: z.string(), text: z.string(), page: z.string() }),
  },
  { "in-app": ({ line, text, page }) => ({ title: line, body: text, link: `/p/${page}` }) },
);
