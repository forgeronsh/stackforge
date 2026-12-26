// What the readings module offers the inbox: what the person still has to read.
import { publicApi } from "@stackforge/sdk";

import { subjectsOf } from "../../shared/access.ts";
import type { ReadingRow } from "./domain/entities/reading.entity.ts";

export { Reading, type ReadingRow } from "./domain/entities/reading.entity.ts";
export type { listReadings } from "./queries/list-readings.query.ts";

export const readingsApi = publicApi("readings", ({ readings, person }) => ({
  /** What the person was asked to read and has not, the most pressing first. */
  mine: (): Promise<ReadingRow[]> =>
    readings.list({
      where: {
        subject: { in: subjectsOf(person) },
        receipts: { none: { personId: person.id } },
        page: { status: "published" },
      },
      orderBy: { askedAt: "asc" },
      limit: 100,
    }),
}));

/** The operations the screens call, as types. */
export type { askReading } from "./actions/ask-reading.action.ts";
export type { markRead } from "./actions/mark-read.action.ts";
export type { remindReaders } from "./actions/remind-readers.action.ts";
export type { stopReading } from "./actions/stop-reading.action.ts";
