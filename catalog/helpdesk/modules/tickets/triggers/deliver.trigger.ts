import { on, trigger, z } from "@stackforge/sdk";

/**
 * A mail leaves a few seconds after it was written, or at the hour chosen: until then it can be
 * called back. One that was called back is no longer there, and nothing leaves.
 */
export const deliver = trigger(
  {
    name: "deliver",
    description: "Send a reply or a side chat at its time.",
    on: on.timer({ input: z.object({ messageId: z.string() }) }),
  },
  ({ messageId }, { post }) => post.deliver(messageId),
);
