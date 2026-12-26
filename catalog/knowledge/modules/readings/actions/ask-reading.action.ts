import { action, domainError, z } from "@stackforge/sdk";

import { Reading } from "../domain/entities/reading.entity.ts";
import { subjectsOf } from "../../../shared/access.ts";
import type { Audience } from "../services/audience.service.ts";

export const askReading = action(
  {
    name: "readings.ask",
    description:
      "Ask people to read a published page and say so: everyone, a team (`team:<id>`) or a person, by a day (`dueOn`, 2027-01-20) or when they can. Asking again changes the day.",
    access: "write",
    input: z.object({
      page: z.string(),
      subject: z.string().min(1).max(100),
      dueOn: z.iso.date().nullable().default(null),
    }),
    output: Reading,
  },
  async ({ page: id, subject, dueOn }, ctx) => {
    const { readings, receipts, ids, clock, person } = ctx;
    const audience = ctx.audience as Audience;
    const page = await audience.pages().page(id);
    if (!(await audience.pages().writes(id)))
      throw domainError("FORBIDDEN", "Only those who write a page ask others to read it.");
    if (page.status !== "published")
      throw domainError("CONFLICT", "Publish the page first, so that they can open it.");
    const [before] = await readings.list({ where: { pageId: id, subject } });
    if (before) {
      const after = await readings.patch(before.id, { dueOn });
      await audience.pages().changed(id);
      return after;
    }
    const reading = await readings.insert(
      Reading.create({
        id: ids.next("rd"),
        pageId: id,
        subject,
        askedBy: person.id,
        askedAt: clock.now(),
        dueOn,
      }),
    );
    // Who asks their own team knows the page: it does not wait for them.
    if (subject !== person.id && subjectsOf(person).includes(subject))
      await receipts.insert({
        id: ids.next("rc"),
        readingId: reading.id,
        personId: person.id,
        readAt: clock.now(),
      });
    await audience.tell(reading, page.title, false);
    await audience.pages().changed(id);
    return reading;
  },
);
