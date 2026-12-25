import { action, domainError, z } from "@stackforge/sdk";

import { emptyLanes, flowOf, WHO } from "../../../shared/flow/flow.ts";
import { missing, Values } from "../../../shared/flow/form.ts";
import { FileRef, Request } from "../domain/entities/request.entity.ts";
import { runKey } from "../services/desk.service.ts";
import { approval } from "../workflows/approval.workflow.ts";

export const sendRequest = action(
  {
    name: "requests.send",
    description:
      "Send a request to those who approve it, new or from a draft, or again after a change was asked (`id`). `values` as in requests.saveDraft. After a change of the answers, everyone is asked again.",
    access: "write",
    input: z.object({
      id: z.string().optional(),
      type: z.string(),
      values: Values,
      files: z.array(FileRef).max(20).default([]),
    }),
    output: z.object({ id: z.string(), num: z.string() }),
  },
  async (input, { clock, desk, sequences, workflows, writer }) => {
    const { before, next } = await writer.write(input);
    const [gap, ...more] = missing(next.fields, next.values);
    if (gap)
      throw domainError(
        "INVALID_INPUT",
        more.length > 0 ? `${more.length + 1} answers are missing.` : `Missing: ${gap.label}.`,
      );
    const { code } = await desk.types.get(next.typeId);
    const people = await desk.types.approvers(next.byId, next.ownerId);
    const steps = flowOf(next.rules, next.after, next, people);
    const [nobody] = emptyLanes(steps);
    if (nobody)
      throw domainError(
        "PRECONDITION_FAILED",
        `Nobody can answer for "${WHO[nobody.who].label}" yet. An admin chooses who in the settings of Requests.`,
      );
    const num = next.num ?? `${code}-${await sequences.next(code)}`;
    const now = clock.now();
    const sent = await desk.move(
      before,
      Request.send(next, { num, steps, before: before?.values ?? {}, now }),
    );
    if (before?.status === "sent-back")
      await desk.note(sent, "changed it and sent it again", "event");
    await workflows.start(approval, { requestId: sent.id }, { key: runKey(sent) });
    return { id: sent.id, num };
  },
);
