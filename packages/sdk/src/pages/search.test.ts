import { expect, it } from "vitest";

import { searchApps, type AppAnswer } from "./search.ts";

const answering = (chunks: string[], status = 200) =>
  (async () =>
    new Response(
      new ReadableStream({
        start(c) {
          for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
          c.close();
        },
      }),
      { status },
    )) as unknown as typeof fetch;

it("tells the apps asked, then each answer, wherever the lines are cut", async () => {
  const apps: string[][] = [];
  const answers: AppAnswer[] = [];
  const hit = { title: "Été", path: "/a", url: "https://tasks.acme.test/a" };
  const text = [
    JSON.stringify({ apps: ["tasks", "crm"] }),
    JSON.stringify({ app: "tasks", hits: [hit], more: true }),
    JSON.stringify({ app: "crm", failed: true }),
    "",
  ].join("\n");
  await searchApps(
    "ete",
    { onApps: (a) => apps.push(a), onAnswer: (a) => answers.push(a) },
    answering([text.slice(0, 9), text.slice(9, 60), text.slice(60)]),
  );
  expect(apps).toEqual([["tasks", "crm"]]);
  expect(answers).toEqual([
    { app: "tasks", hits: [hit], more: true, failed: false },
    { app: "crm", hits: [], more: false, failed: true },
  ]);
});

it("fails when the front does not answer", async () => {
  await expect(searchApps("x", { onAnswer: () => {} }, answering([], 404))).rejects.toThrow(
    "did not answer",
  );
});
