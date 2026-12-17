import { OrgFake } from "@stackforge/testing";
import { describe, expect, it } from "vitest";

import { action, app, query, z } from "./index.ts";
import { testApp } from "./testing.ts";

const system = (why: string) => ({ level: "system" as const, why });

const administration = app({
  id: "forgeron.admin",
  name: "Administration",
  modules: ["members"],
  permissions: {
    "system.members.manage": system("Invite people and make teams."),
    "system.roles.manage": system("Give teams a role in each app."),
  },
});

const invite = action(
  {
    name: "members.invite",
    description: "Invites an address into teams.",
    access: "admin",
    input: z.object({ email: z.string(), teams: z.array(z.string()) }),
  },
  async ({ email, teams }, { admin }) => admin.members.invite(email, teams),
);

const versions = query(
  {
    name: "members.versions",
    description: "The versions of Notes.",
    access: "admin",
    input: z.object({}),
  },
  async (_input, { admin }) => admin.apps.versions("notes"),
);

const org = () =>
  new OrgFake({
    people: { per_camille: { email: "camille@moreau.fr", teams: ["admin"] } },
    now: () => "2027-01-01T09:00:00Z",
  });

describe("ctx.admin, the Administration of the Organization", () => {
  it("acts on the Organization as the admin who calls", async () => {
    const o = org();
    const t = testApp({ app: administration, definitions: [{ invite }], org: o });
    const camille = t.as({ member: { id: "per_camille", teams: ["admin"] } });
    await expect(camille.run(invite, { email: "lea@moreau.fr", teams: [] })).resolves.toMatchObject(
      { invitation: { email: "lea@moreau.fr", invited_by: "per_camille" } },
    );
    expect(o.invitations).toHaveLength(1);
    expect(t.audit.at(-1)).toMatchObject({ op: "admin.members.invite", decision: "allow" });
  });

  it("refuses an op whose system permission app.ts does not ask for", async () => {
    const t = testApp({ app: administration, definitions: [{ versions }], org: org() });
    const camille = t.as({ member: { id: "per_camille", teams: ["admin"] } });
    await expect(camille.run(versions, {})).rejects.toThrow(/system\.apps\.manage/);
  });

  it("is unavailable without an Organization", async () => {
    const t = testApp({ app: administration, definitions: [{ invite }] });
    const camille = t.as({ member: { id: "per_camille", teams: ["admin"] } });
    await expect(camille.run(invite, { email: "lea@moreau.fr", teams: [] })).rejects.toThrow(
      /nothing to administer/,
    );
  });
});
