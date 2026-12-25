import { event, z } from "@stackforge/sdk";

export const pageTold = event({
  name: "page.told",
  description: "Something about a page that some people should hear of: a mention, a share, a yes.",
  payload: z.object({
    kind: z.enum(["mention", "shared", "asked", "approved", "returned"]),
    pageId: z.string(),
    actorId: z.string(),
    personIds: z.array(z.string()),
    text: z.string(),
  }),
});
