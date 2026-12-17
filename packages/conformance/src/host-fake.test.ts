import { HostFake } from "@stackforge/testing";
import { describe, expect, it } from "vitest";

import { loadGroups, report, runGuarantee, runSuite, type Implementation } from "./index.ts";

const hostFake: Implementation = {
  name: "HostFake",
  open(header) {
    const host = new HostFake(header);
    return { call: (call) => host.call(call), audit: () => host.audit };
  },
};

describe("host-api/1 conformance against HostFake", () => {
  const cases = loadGroups().flatMap((group) =>
    group.guarantees.map((guarantee) => ({
      name: `${guarantee.id} ${guarantee.title}`,
      group,
      guarantee,
    })),
  );
  it.each(cases)("$name", async ({ group, guarantee }) => {
    const outcome = await runGuarantee(hostFake, group, guarantee);
    expect(outcome.failures).toEqual([]);
  });

  it("reports one line per guarantee", async () => {
    const outcomes = await runSuite(hostFake);
    const text = report(hostFake.name, outcomes);
    expect(text.split("\n")[0]).toBe(
      `host-api/1 conformance, HostFake: ${outcomes.length}/${outcomes.length}`,
    );
    expect(text).toContain("pass  HA-TRUST-07");
  });
});
