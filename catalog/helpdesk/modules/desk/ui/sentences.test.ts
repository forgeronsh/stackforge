import { expect, test } from "vitest";

import { hoursWords, momentWords, stepWords, zoneWords } from "./sentences.ts";

const names = { person: () => "Léa Martin", label: () => "Returns", reply: () => "On its way" };
const day = [{ from: "09:00", to: "18:00" }];

test("a rule reads as a sentence", () => {
  expect(momentWords({ on: "silent", days: 1 })).toBe("the customer is silent for 1 day");
  expect(momentWords({ on: "due", minutes: 30 })).toBe("a reply is due in 30 minutes");
  expect(momentWords({ on: "due", minutes: 120 })).toBe("a reply is due in 2 hours");
  expect(stepWords({ do: "priority", priority: 2 }, names)).toBe("set the priority to High");
  expect(stepWords({ do: "assign", personId: "p" }, names)).toBe("assign to Léa Martin");
  expect(stepWords({ do: "reply", replyId: "r" }, names)).toBe("send “On its way”");
});

test("days with the same hours are said together, a closed day cuts them", () => {
  const morning = [{ from: "09:00", to: "12:00" }];
  const week = { mon: day, tue: day, wed: [], thu: day, fri: day, sat: morning };
  expect(hoursWords({ timeZone: "Europe/Paris", week, closed: [] })).toBe(
    "Monday to Tuesday 09:00 to 18:00, Thursday to Friday 09:00 to 18:00, Saturday 09:00 to 12:00",
  );
  expect(hoursWords(null)).toBe("Day and night, every day");
});

test("a time zone is said by its city", () => {
  expect(zoneWords("America/New_York")).toBe("New York");
});
