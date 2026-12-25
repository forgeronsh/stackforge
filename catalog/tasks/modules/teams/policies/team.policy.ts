import { policy } from "@stackforge/sdk";

import type { TeamRow } from "../domain/entities/team.entity.ts";

/**
 * Who may do what with a team. A public team is seen by everyone in the app and takes issues
 * from anyone who writes; a private one only from its members. Its lead and the app's admins
 * manage its workflow, labels and settings.
 */
export const teamPolicy = policy("team", {
  read: ({ person }, team: TeamRow) =>
    !team.private || team.memberIds.includes(person.id) || person.has("admin"),
  file: ({ person }, team: TeamRow) =>
    team.archivedAt === null &&
    (!team.private || team.memberIds.includes(person.id) || person.has("admin")),
  join: ({ person }, team: TeamRow) => !team.private || person.has("admin"),
  manage: ({ person }, team: TeamRow) => team.leadId === person.id || person.has("admin"),
});
