import { policy } from "@stackforge/sdk";

import type { TeamRow } from "../domain/entities/team.entity.ts";

/**
 * Who may do what with a team. A public team is seen by everyone in the app and takes issues
 * from anyone who writes; a private one only from its members. Its lead and the app's admins
 * manage its workflow, labels and settings.
 */
export const teamPolicy = policy("team", {
  read: ({ caller }, team: TeamRow) =>
    !team.private || team.memberIds.includes(caller.id) || caller.has("admin"),
  file: ({ caller }, team: TeamRow) =>
    team.archivedAt === null &&
    (!team.private || team.memberIds.includes(caller.id) || caller.has("admin")),
  join: ({ caller }, team: TeamRow) => !team.private || caller.has("admin"),
  manage: ({ caller }, team: TeamRow) => team.leadId === caller.id || caller.has("admin"),
});
