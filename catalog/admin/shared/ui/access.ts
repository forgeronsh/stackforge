// Giving a team, a person or everyone a role in an app: the same change from a team, the roles and the app.
import { useAction } from "@stackforge/sdk/pages";

import type { setAccess } from "../../modules/apps/index.ts";
import { grantOf, roleName, subjectName, type AppView, type Grant } from "./org.ts";
import { useChange, useHere } from "./shell.tsx";

export function useSetAccess() {
  const { org } = useHere();
  const change = useChange();
  const set = useAction<typeof setAccess>("apps.setAccess");
  /** `until`: when it ends by itself. Left out, the end it already has is kept. */
  return (app: AppView, subject: string, grant: Grant, until?: string): Promise<boolean> => {
    const name = subjectName(org, subject);
    const ends = app.access.find((line) => line.subject === subject)?.until;
    const put = (to: Grant, end: string | undefined) => () =>
      set.run({ app: app.id, subject, grant: to, ...(end ? { until: end } : {}) });
    const before: Grant = grantOf(app, subject) ?? { kind: "none" };
    return change(
      put(grant, until ?? ends),
      grant.kind === "none"
        ? `${name} no longer has a role in ${app.name}`
        : `${name}: ${roleName(app, grant)} in ${app.name}`,
      put(before, ends),
    );
  };
}
