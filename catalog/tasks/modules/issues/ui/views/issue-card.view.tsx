// An issue as a card in the conversation: what it is, where it stands, and the buttons to move it.
import { view, z } from "@stackforge/sdk";
import { type ViewProps } from "@stackforge/sdk/views";

import "../../../../shared/ui/views.css";
import { IssueDetail } from "../../../../shared/ui/issue-detail.tsx";

const Params = z.object({ key: z.string().min(1) });

function IssueCard(props: ViewProps<z.infer<typeof Params>>) {
  return <IssueDetail issueKey={props.params.key} />;
}

export const issueCard = view(
  {
    name: "issue-card",
    kind: "card",
    title: "Issue",
    description:
      "One issue by key (OPS-142): its title, status, priority, due date and assignee, with buttons to start, finish or cancel it and a line to comment. Pass params { key }.",
    access: "read",
    params: Params,
  },
  IssueCard,
);
