import { expect, test } from "vitest";

import { CAMILLE, mount } from "../../../test-app.ts";
import { declineVersion } from "../../apps/actions/decline-version.action.ts";
import { inviteMember } from "../../people/actions/invite-member.action.ts";
import { searchAudit } from "./search-audit.query.ts";

test("the audit shows what an admin did, filtered by member and by app", async () => {
  const { camille } = mount();
  await camille.run(inviteMember, { email: "lea@moreau.fr" });
  await camille.run(declineVersion, { app: "notes" });
  const mine = await camille.run(searchAudit, { person: CAMILLE });
  expect(mine.events.map((e) => (e as { op: string }).op)).toEqual(
    expect.arrayContaining(["admin.members.invite", "admin.apps.decline"]),
  );
  const ofAdministration = await camille.run(searchAudit, { app: "admin", decision: "allow" });
  expect(ofAdministration.events.length).toBeGreaterThan(0);
  const nobody = await camille.run(searchAudit, { person: "per_nobody" });
  expect(nobody.events).toEqual([]);
});
