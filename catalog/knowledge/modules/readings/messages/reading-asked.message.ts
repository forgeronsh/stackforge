import { message, z } from "@stackforge/sdk";

export const readingAsked = message(
  {
    name: "reading-asked",
    description: "A page to read, the first time and when someone reminds of it.",
    payload: z.object({
      page: z.string(),
      title: z.string(),
      by: z.string(),
      again: z.boolean(),
    }),
  },
  {
    "in-app": ({ page, title, by, again }) => ({
      title: again ? `Still to read: ${title}` : `To read: ${title}`,
      body: again ? `${by} reminds you of it.` : `${by} asks you to read this page.`,
      link: `/p/${page}`,
    }),
  },
);
