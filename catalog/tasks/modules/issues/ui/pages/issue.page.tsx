// One issue on its own page: its words in the middle, its properties on the right.
import { Copy01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { Link, navigate, useParams } from "@stackforge/sdk/pages";
import { useContext } from "react";

import { CatalogContext } from "../../../../shared/ui/catalog.ts";
import { Detail, More } from "../../../../shared/ui/detail.tsx";
import { BarButton } from "../../../../shared/ui/patterns.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { Frame, inTasks } from "../../../../shared/ui/shell.tsx";
import { useTools } from "../../../../shared/ui/use-tools.ts";
import type { getIssue } from "../../queries/get-issue.query.ts";

function IssuePage() {
  const key = useParams<{ key: string }>().key.toUpperCase();
  const catalog = useContext(CatalogContext);
  const tools = useTools();
  const issue = useRead<typeof getIssue>("issues.get", { issue: key }).data?.issue;
  const team = catalog.teams.find((t) => t.id === issue?.teamId);
  return (
    <Frame
      start={issue ? { teamId: issue.teamId, projectId: issue.projectId } : {}}
      title={
        <>
          {team ? <Link to={`/teams/${team.key}`}>{team.name}</Link> : null}
          <b>{issue?.key ?? key}</b>
        </>
      }
      actions={
        issue ? (
          <>
            <BarButton
              icon={Copy01Icon}
              label="Copy link"
              onClick={() => {
                navigator.clipboard
                  .writeText(window.location.href)
                  .then(() => tools.say("Link copied"), tools.fail);
              }}
            />
            <More issue={issue} onGone={() => navigate(team ? `/teams/${team.key}` : "/")} />
          </>
        ) : null
      }
    >
      <Detail
        key={key}
        page
        issueKey={key}
        seed={issue}
        onOpen={(other) => navigate(`/issues/${other}`)}
      />
    </Frame>
  );
}

export const issuePage = page(
  { name: "issue", path: "/issues/:key", title: "Issue", access: "read" },
  inTasks(IssuePage),
);
