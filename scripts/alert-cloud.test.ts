import { describe, expect, it } from "vitest";

import { judge } from "./alert-cloud.ts";

const event = (status: number, path = "/admin/api/apps.list") => ({
  $workers: {
    event: { request: { url: `https://acme.forgeron.sh${path}` }, response: { status } },
  },
});
const many = (n: number, status: number) => Array.from({ length: n }, () => event(status));

describe("5xx alert", () => {
  it("is quiet on healthy traffic", () => {
    expect(judge(many(100, 200)).alert).toBe(false);
  });
  it("ignores a lone error in a quiet period", () => {
    expect(judge([...many(2, 200), event(503)]).alert).toBe(false);
  });
  it("ignores a few errors in heavy traffic", () => {
    expect(judge([...many(200, 200), ...many(6, 500)]).alert).toBe(false);
  });
  it("fires when many requests fail", () => {
    const verdict = judge([...many(10, 200), ...many(10, 503)]);
    expect(verdict).toMatchObject({ alert: true, errors: 10, total: 20 });
    expect(verdict.worst[0]).toContain("503 acme.forgeron.sh/admin/api/apps.list");
  });
  it("skips events that are not requests", () => {
    expect(judge([{}, { $workers: {} }]).total).toBe(0);
  });
});
