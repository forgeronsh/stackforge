/**
 * The addresses the events of an Organization's apps are sent to. What its owner changes, as the
 * CLI sends it to the control plane.
 */
import { z } from "zod";

import { EventNameSchema } from "./manifest/schema.ts";

const Id = z.string().max(64);

/** One change. The app is named by its address (`notes`) or its id. */
export const WebhookChange = z.discriminatedUnion("do", [
  z.strictObject({
    do: z.literal("add"),
    app: z.string().max(128),
    url: z.string().max(2048),
    events: z.array(EventNameSchema).min(1).max(64),
  }),
  z.strictObject({
    do: z.literal("events"),
    id: Id,
    events: z.array(EventNameSchema).min(1).max(64),
  }),
  z.strictObject({ do: z.literal("stop"), id: Id }),
  z.strictObject({ do: z.literal("start"), id: Id }),
  z.strictObject({ do: z.literal("new-secret"), id: Id }),
  z.strictObject({ do: z.literal("remove"), id: Id }),
]);
export type WebhookChange = z.infer<typeof WebhookChange>;
