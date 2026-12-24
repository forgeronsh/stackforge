/**
 * The Updates page of an Organization: where each of its apps stands (live version, waiting for an
 * admin's approval, waiting for a first version). It reads only what the console already knows;
 * the runtime has no version of its own to show, Forgeron Cloud keeps it current.
 */
import type { ReactNode } from "react";
import { Empty, Grid, Heading, Notice, Tag } from "./console-ui.tsx";

/** The parts of an app this page reads (structurally the console's `OrganizationView["apps"]`). */
export interface UpdatesApp {
  app: string;
  version: string | null;
  live: boolean;
  pending: boolean;
}

/** The apps that wait for an admin: a version asking for more access than the live one. */
export const waitingForApproval = (apps: readonly UpdatesApp[]): UpdatesApp[] =>
  apps.filter((a) => a.pending);

function State({ app }: { app: UpdatesApp }) {
  if (app.pending) return <Tag tone="amber">Waiting for approval</Tag>;
  if (!app.live) return <Tag tone="gray">Waiting for a version</Tag>;
  return (
    <Tag tone="green" dot>
      Up to date
    </Tag>
  );
}

export function UpdatesPage({
  apps,
  adminUrl,
}: {
  apps: readonly UpdatesApp[];
  adminUrl: string | null;
}): ReactNode {
  const waiting = waitingForApproval(apps);
  return (
    <>
      {waiting.length === 0 ? null : (
        <Notice tone="amber">
          <b>
            {waiting.length} {waiting.length === 1 ? "app waits" : "apps wait"} for an admin.
          </b>{" "}
          A new version asks for more access than the one that runs.{" "}
          {adminUrl === null ? null : <a href={adminUrl}>Review it in Administration</a>}
        </Notice>
      )}
      <Heading title="Apps" line="The version of each app that runs now, and what it waits for." />
      {apps.length === 0 ? (
        <Empty
          stamp="marketplace"
          title="No app yet"
          text="Updates of an app show here once it is installed."
        />
      ) : (
        <Grid
          head={["App", "Version", "State"]}
          rows={apps.map((a) => [
            <b key="n">{a.app}</b>,
            a.version === null ? (
              <span key="v" className="fg-faint">
                None
              </span>
            ) : (
              <span key="v" className="fg-mono">
                {a.version}
              </span>
            ),
            <State key="s" app={a} />,
          ])}
        />
      )}
      <Heading title="Runtime" />
      <Empty
        stamp="success"
        title="Nothing to do"
        text="Forgeron Cloud keeps the Organization's runtime current, and does not ask you to update it."
      />
    </>
  );
}
