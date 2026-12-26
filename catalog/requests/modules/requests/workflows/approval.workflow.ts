// The course of one request: each step asks its people, waits as long as it takes, and reminds
// them once when they are late. The host keeps the answers; the request shows them.
//
// An answer given in Requests is written on the request at once by its action, and once more here:
// the second writing changes nothing. An answer given elsewhere (the Hub) is written here.
import { workflow, z, type Context } from "@stackforge/sdk";

import { waitingOn } from "../../../shared/flow/flow.ts";
import type { RequestRow } from "../domain/entities/request.entity.ts";

class Declined extends Error {}

export const approval = workflow(
  {
    name: "approval",
    description: "Asks the people of each step of a request, one step after the other.",
    input: z.object({ requestId: z.string() }),
  },
  async ({ requestId }, { step }) => {
    const plan = await step.run("open", async ({ desk, requests }: Context) => {
      const row: RequestRow = await requests.get(requestId);
      return {
        // Read alone behind the bell and on the Hub, so it says who asks.
        title: `${await desk.nameOf(row.byId)}: ${row.title}`.slice(0, 200),
        show: { Type: row.typeName, ...(row.amount === null ? {} : { Amount: row.amount }) },
        stages: row.steps
          .filter((s) => s.state === "current" || s.state === "todo")
          .map((s) => ({
            id: s.id,
            lanes: s.lanes
              .filter((l) => l.kind === "approval")
              .map(({ id, people, need }) => ({ id, people, need })),
          }))
          .filter((s) => s.lanes.length > 0),
      };
    });

    /** Beside the approvals: one reminder when the step is late and still waits. */
    const remind = async (stage: string) => {
      const due = await step.run(`due ${stage}`, async ({ requests }: Context) =>
        ((await requests.get(requestId)) as RequestRow).dueAt?.toISOString(),
      );
      if (due === null) return;
      await step.sleepUntil(`late ${stage}`, due);
      await step.run(`remind ${stage}`, async ({ clock, desk, requests }: Context) => {
        const row: RequestRow = await requests.get(requestId);
        const current = row.steps.find((s) => s.id === stage)?.state === "current";
        if (!current || row.status !== "waiting") return;
        await desk.tell(waitingOn(row.steps), row, `Still waiting for you: ${row.title}`);
        await requests.save({ ...row, remindedAt: clock.now() });
      });
    };

    for (const stage of plan.stages) {
      // A reminder that fails must not stop the approval.
      void remind(stage.id).catch(() => undefined);
      try {
        await Promise.all(
          stage.lanes.map(async (lane) => {
            const { status, answers } = await step.approval(`approve ${lane.id}`, {
              to: lane.people.map((person) => ({ person })),
              title: plan.title,
              show: plan.show,
              // Where the Hub and the bell open it.
              link: `/r/${requestId}`,
              need: lane.need,
            });
            await step.run(`record ${lane.id}`, async ({ desk }: Context) => {
              for (const { person, approved, comment, at } of answers)
                await desk.record(requestId, lane.id, {
                  by: person,
                  ok: approved,
                  at: at.toISOString(),
                  note: comment,
                });
            });
            if (status !== "approved") throw new Declined();
          }),
        );
      } catch (error) {
        if (error instanceof Declined) return;
        throw error;
      }
    }
  },
);
