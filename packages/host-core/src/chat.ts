/**
 * What an app posts in a chat tool, written the way the tool asks for it. A channel's address is
 * a Slack incoming webhook or a Teams workflow ("Send webhook alerts to a channel"): whoever has
 * it can post there, so it stays in the Vault. `chat.rs` of `sf-serve` does the same;
 * `fixtures/chat/` says what is expected of both.
 */
import type { operations } from "@stackforge/contracts/host-api";
import type { z } from "zod";

/** A message of an app for one of its channels, as the host keeps it until it is posted. */
export type OutgoingChat = Omit<z.output<(typeof operations)["chat.send"]["args"]>, "id"> & {
  id: string;
};

export type ChatTool = "slack" | "teams";

/** What a chat tool says of one message. */
export type ChatAnswer =
  | { posted: true }
  /** `retry`: the same message may pass later; `after`: not before these seconds. */
  | { posted: false; retry: boolean; after: number | null; reason: string };

/** The tool an address posts to; null when it is not one a chat tool gives. */
export function chatTool(address: string): ChatTool | null {
  if (address.length > 2000 || !URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "")
    return null;
  if (url.hostname === "hooks.slack.com" && url.pathname.startsWith("/services/")) return "slack";
  const workflow = [".api.powerplatform.com", ".logic.azure.com"];
  return workflow.some((end) => url.hostname.endsWith(end)) ? "teams" : null;
}

/** The three characters Slack reads as its own marks. */
const slackText = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function slackBody({ title, text, fields = [] }: OutgoingChat, link: Link | null): unknown {
  // `plain_text`: what an app read from someone can neither call the channel nor hide a link.
  const plain = (value: string) => ({ type: "plain_text", text: value, emoji: false });
  return {
    // What the notification of the message shows.
    text: slackText(title ?? text ?? ""),
    unfurl_links: false,
    blocks: [
      ...(title === undefined ? [] : [{ type: "header", text: plain(title) }]),
      ...(text === undefined ? [] : [{ type: "section", text: plain(text) }]),
      ...(fields.length === 0
        ? []
        : [
            {
              type: "section",
              fields: fields.map(({ name, value }) => plain(`${name}\n${value}`)),
            },
          ]),
      ...(link === null
        ? []
        : [
            {
              type: "section",
              text: { type: "mrkdwn", text: `<${slackText(link.url)}|${slackText(link.text)}>` },
            },
          ]),
    ],
  };
}

function teamsBody({ title, text, fields = [] }: OutgoingChat, link: Link | null): unknown {
  // Runs of text: a `TextBlock` would read Markdown, links included.
  const run = (value: string, look: object = {}) => ({ type: "TextRun", text: value, ...look });
  const line = (...inlines: object[]) => ({ type: "RichTextBlock", inlines });
  const lines = (text ?? "").split("\n").filter((l) => l.trim() !== "");
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.2",
          body: [
            ...(title === undefined ? [] : [line(run(title, { size: "Large", weight: "Bolder" }))]),
            ...lines.map((l) => line(run(l))),
            ...fields.map(({ name, value }) =>
              line(run(`${name}: `, { weight: "Bolder" }), run(value)),
            ),
          ],
          ...(link === null
            ? {}
            : { actions: [{ type: "Action.OpenUrl", title: link.text, url: link.url }] }),
        },
      },
    ],
  };
}

interface Link {
  text: string;
  url: string;
}

/** The body to post for a message; `origin` is the app's own address, which its link opens. */
export function chatBody(tool: ChatTool, message: OutgoingChat, origin: string | null): unknown {
  const { link } = message;
  const opens =
    link === undefined || origin === null
      ? null
      : { text: link.text, url: `${origin}${link.path}` };
  return tool === "slack" ? slackBody(message, opens) : teamsBody(message, opens);
}

/**
 * What an answer of the tool means. Slack says why it refuses in one word (`no_service`), kept as
 * the reason; anything longer is left out, since it could hold a part of the address.
 */
export function chatAnswer(status: number, retryAfter: string | null, body: string): ChatAnswer {
  if (status >= 200 && status < 300) return { posted: true };
  const word = body.trim();
  const seconds = Number.parseInt(retryAfter ?? "", 10);
  return {
    posted: false,
    retry: status === 408 || status === 429 || status >= 500,
    after: status === 429 ? Math.min(Math.max(seconds || 60, 1), 3600) : null,
    reason: /^[a-z_]{1,40}$/.test(word) ? word : `HTTP ${status}`,
  };
}
