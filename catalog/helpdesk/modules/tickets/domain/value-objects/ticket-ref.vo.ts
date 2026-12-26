import { vo, z } from "@stackforge/sdk";

/** A ticket as a person or a tool names it: its number (2291, "#2291") or its id. */
export const TicketRef = vo("TicketRef", z.union([z.int().min(1), z.string().min(1).max(100)]));

/** One ticket or up to a hundred, changed together. */
export const TicketRefs = z.array(TicketRef).min(1).max(100);

/** What a change gives back: the id undoes it, the numbers say what changed. */
export const Changed = z.object({ change: z.string(), numbers: z.array(z.int()) });

/** A file the page sent with tickets.attach. */
export const GivenFiles = z
  .array(z.object({ key: z.string().max(500), name: z.string().min(1).max(200) }))
  .max(10)
  .default([]);
