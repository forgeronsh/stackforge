// Giving a team, or everyone, a role in an app: the same change from a team, the roles and the app.
import { useAction } from "@stackforge/sdk/pages";

import type { setAccess } from "../../modules/apps/index.ts";
import { grantOf, roleName, subjectName, type AppView, type Grant } from "./org.ts";
import { useChange, useHere } from "./shell.tsx";

export function useSetAccess() {
  const { org } = useHere();
  const change = useChange();
  const set = useAction<typeof setAccess>("apps.setAccess");
  return (app: AppView, subject: string, grant: Grant): Promise<boolean> => {
    const name = subjectName(org, subject);
    const before: Grant = grantOf(app, subject) ?? { kind: "none" };
    return change(
      () => set.run({ app: app.id, subject, grant }),
      grant.kind === "none"
        ? `${name} no longer has a role in ${app.name}`
        : `${name}: ${roleName(app, grant)} in ${app.name}`,
      () => set.run({ app: app.id, subject, grant: before }),
    );
  };
}
