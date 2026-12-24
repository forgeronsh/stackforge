import type { HistoryEntry, InstallState } from "@stackforge/host-core/install";
import { describe, expect, it } from "vitest";
import { baseUpdate } from "./base-update.ts";

const release = (version: string) => ({ version, digest: `sha256:${version}` });

const installed = (
  version: string,
  more: { kept?: string[]; pending?: string } = {},
): InstallState =>
  ({
    current: release(version),
    kept: (more.kept ?? []).map(release),
    pending: more.pending === undefined ? null : { release: release(more.pending) },
  }) as InstallState;

describe("baseUpdate", () => {
  it("never installs an app the Organization does not have", () => {
    expect(baseUpdate(null, [], release("1.0.0"))).toBe("skip");
    expect(baseUpdate({ ...installed("1.0.0"), current: null }, [], release("1.0.0"))).toBe("skip");
  });

  it("sends a newer version, never an older one", () => {
    expect(baseUpdate(installed("1.0.0"), [], release("1.1.0"))).toBe("install");
    expect(baseUpdate(installed("1.1.0"), [], release("1.0.0"))).toBe("skip");
  });

  it("does not resend a version waiting for an admin", () => {
    const state = installed("1.0.0", { pending: "1.1.0" });
    expect(baseUpdate(state, [], release("1.1.0"))).toBe("waiting");
    expect(baseUpdate(state, [], release("1.2.0"))).toBe("install");
  });

  it("does not bring back a version an admin rolled back from or refused", () => {
    expect(baseUpdate(installed("1.0.0", { kept: ["1.1.0"] }), [], release("1.1.0"))).toBe("skip");
    const history = [{ action: "declined", version: "1.1.0" }] as HistoryEntry[];
    expect(baseUpdate(installed("1.0.0"), history, release("1.1.0"))).toBe("skip");
    expect(baseUpdate(installed("1.0.0"), history, release("1.2.0"))).toBe("install");
  });
});
