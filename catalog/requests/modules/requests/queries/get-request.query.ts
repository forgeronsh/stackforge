import { query, z } from "@stackforge/sdk";

import { PersonView } from "../../types/index.ts";
import { Note, type NoteRow } from "../domain/entities/note.entity.ts";
import { Request } from "../domain/entities/request.entity.ts";
import { TeamView } from "../services/checks.service.ts";

export const getRequest = query(
  {
    name: "requests.get",
    description:
      "One request: its answers, where it stands and who it waits for (steps), its comments, and what deserves a look (warn) or was checked (ok).",
    access: "read",
    input: z.object({ id: z.string() }),
    output: z.object({
      request: Request,
      notes: z.array(Note),
      warn: z.array(z.string()),
      ok: z.array(z.string()),
      /** For time off: the same team on those days. */
      team: TeamView.nullable(),
      people: z.array(PersonView),
    }),
  },
  async ({ id }, { checks, desk, notes, person }) => {
    const request = await desk.readable(id);
    const talk: NoteRow[] = await notes.list({
      where: { requestId: id },
      orderBy: { at: "asc" },
      limit: 500,
    });
    const { warn, ok, team } = await checks.of(request);
    const lanes = request.steps.flatMap((s: { lanes: { people: string[] }[] }) => s.lanes);
    const people = await desk.types.people([
      request.byId,
      person.id,
      ...(request.backById ? [request.backById] : []),
      ...lanes.flatMap((l: { people: string[] }) => l.people),
      ...talk.map((n) => n.byId),
      ...(team?.rows ?? []).map((r: { id: string }) => r.id),
    ]);
    return { request, notes: talk, warn, ok, team, people };
  },
);
