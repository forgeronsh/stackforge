// How a role reads: the grant a subject has in an app, its name, and the choices of a picker.
import type { ResultOf } from "@stackforge/sdk/pages";

import type { listApps } from "../../modules/apps/index.ts";

export type AppView = ResultOf<typeof listApps>[number];
export type Grant = AppView["access"][number]["grant"];

/** The grant of `subject` in the app, or null when it gets nothing. */
export const grantOf = (access: AppView["access"], subject: string): Grant | null =>
  access.find((line) => line.subject === subject)?.grant ?? null;

/** The roles the app declares, then every level, then nothing. */
export const roleOptions = (app: AppView) => [
  ...app.profiles.map((p) => ({ value: p.name, label: p.label, hint: p.levels.join(" ") })),
  { value: "all", label: "Every level" },
  { value: "none", label: "No access" },
];

/** Who a subject is, in words. */
export const subjectLabel = (subject: string, teams: Map<string, string>) =>
  subject === "everyone" ? "Everyone" : (teams.get(subject.slice(5)) ?? subject.slice(5));
