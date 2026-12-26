import { expect, test } from "vitest";

import { JULES, mount } from "../../../test-app.ts";
import { setAccess } from "../../apps/actions/set-access.action.ts";
import { deleteTeam } from "./delete-team.action.ts";
import { putTeam } from "./put-team.action.ts";
import { setTeamMember } from "./set-team-member.action.ts";

test("a deleted team leaves its people and its roles behind", async () => {
  const { camille, org } = mount();
  await camille.run(putTeam, { name: "Sales" });
  await camille.run(setTeamMember, { team: "sales", person: JULES, member: true });
  await camille.run(setAccess, { app: "notes", subject: "team:sales", grant: { kind: "all" } });
  await camille.run(deleteTeam, { team: "sales" });
  expect(org.teams.has("sales")).toBe(false);
  expect(org.people.get(JULES)?.teams).toEqual([]);
  expect(org.apps.get("notes")?.access).not.toHaveProperty("team:sales");
});

test("the admins can't be deleted, and a member deletes nothing", async () => {
  const { camille, jules } = mount();
  await expect(camille.run(deleteTeam, { team: "admin" })).rejects.toThrow(/built in/);
  await expect(jules.run(deleteTeam, { team: "admin" })).rejects.toThrow(/admin/);
});
