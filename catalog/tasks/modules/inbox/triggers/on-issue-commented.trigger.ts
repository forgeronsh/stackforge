import { on, trigger } from "@stackforge/sdk";

/** A comment: the mentioned people first, then everyone who follows the issue. */
export const onIssueCommented = trigger(
  { name: "inbox-on-issue-commented", on: on.event("issue.commented", { mode: "sync" }) },
  async (payload, { deliver }) => {
    const p = payload as {
      issueId: string;
      key: string;
      title: string;
      actorId: string;
      excerpt: string;
      mentionIds: string[];
      subscriberIds: string[];
    };
    await deliver(p, [
      ...p.mentionIds.map((id): [string, "mentioned", string] => [
        id,
        "mentioned",
        `Mentioned on ${p.key}: ${p.excerpt}`,
      ]),
      ...p.subscriberIds.map((id): [string, "commented", string] => [
        id,
        "commented",
        `Comment on ${p.key}: ${p.excerpt}`,
      ]),
    ]);
  },
);
