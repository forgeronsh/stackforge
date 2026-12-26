import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listMembers } from "../queries/list-members.query.ts";
import { cancelInvitation, renewInvitation } from "./change-invitation.action.ts";
import { inviteMember } from "./invite-member.action.ts";

test("an invitation is sent again, then taken back", async () => {
  const { camille } = mount();
  await camille.run(inviteMember, { email: "lea@moreau.fr", teams: [] });
  const waiting = async () => (await camille.run(listMembers, {})).invitations.map((i) => i.id);
  const [first = ""] = await waiting();
  const { invitation } = await camille.run(renewInvitation, { invitation: first });
  expect(invitation).not.toBe(first);
  expect(await waiting()).toEqual([invitation]);
  await camille.run(cancelInvitation, { invitation });
  expect(await waiting()).toEqual([]);
  await expect(camille.run(cancelInvitation, { invitation })).rejects.toThrow(/no longer waits/);
});
