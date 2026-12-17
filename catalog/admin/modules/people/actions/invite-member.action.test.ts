import { expect, test } from "vitest";

import { JULES, mount } from "../../../test-app.ts";
import { listMembers } from "../queries/list-members.query.ts";
import { inviteMember } from "./invite-member.action.ts";

test("an admin invites an address into teams, and the invitation waits", async () => {
  const { camille } = mount();
  const invitation = await camille.run(inviteMember, { email: "Lea@Moreau.fr", teams: ["admin"] });
  expect(invitation).toMatchObject({ email: "lea@moreau.fr", teams: ["admin"] });
  const listed = await camille.run(listMembers, {});
  expect(listed.invitations).toHaveLength(1);
  expect(listed.people.map((p) => p.name)).toEqual(["Camille Moreau", "Jules Petit"]);
});

test("an address that is already a person is refused", async () => {
  const { camille } = mount();
  await expect(camille.run(inviteMember, { email: "jules@moreau.fr" })).rejects.toThrow(
    /already a person/,
  );
});

test("a member outside the admin team cannot open Administration", async () => {
  const { jules } = mount();
  await expect(jules.run(inviteMember, { email: "x@moreau.fr" })).rejects.toThrow(/access level/);
  void JULES;
});
