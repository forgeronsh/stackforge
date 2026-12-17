import { z } from "zod";

import { HostError } from "./errors.ts";
import { OpName, operations, resourceSchemaFor } from "./ops.ts";

/**
 * Who a call is made for. The kernel copies it from the inbound request: `request_id` ties the
 * call to the request in logs and audit; `ticket` is the opaque proof, issued by the host's
 * front door for each request, job or delivery, of which person (or job) the call acts for.
 * The host trusts the ticket, never an actor the app names itself.
 */
export const CallContext = z.strictObject({
  request_id: z.string().min(1).max(128),
  ticket: z.string().min(1).max(4096).optional(),
});

/** A call as recorded and as sent in the body of the HTTP binding. */
export const HostCall = z
  .strictObject({
    op: OpName,
    resource: z.string().nullable(),
    args: z.unknown(),
    ctx: CallContext.optional(),
  })
  .superRefine((call, issue) => {
    const resource = resourceSchemaFor(call.op).safeParse(call.resource);
    if (!resource.success) {
      issue.addIssue({
        code: "custom",
        path: ["resource"],
        message: `bad resource for ${call.op}`,
      });
    }
    const args = operations[call.op].args.safeParse(call.args);
    if (!args.success) {
      for (const sub of args.error.issues) {
        issue.addIssue({ code: "custom", path: ["args", ...sub.path], message: sub.message });
      }
    }
  });
export type HostCall = z.infer<typeof HostCall>;

export const HostReply = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ ok: z.literal(false), error: HostError }),
]);
export type HostReply = z.infer<typeof HostReply>;

/** Checks a successful reply against the result schema of its op. */
export function parseResult(op: OpName, reply: HostReply) {
  return reply.ok ? operations[op].result.safeParse(reply.result) : null;
}
