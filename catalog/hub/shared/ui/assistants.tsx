// How a member reaches the apps from Claude or another assistant: the Organization's one MCP
// address, and the command that adds it to Claude Code. The card of the workspace prototype.
import { BubbleChatIcon } from "@forgeron/icons";
import { CopyBlock } from "@stackforge/ui/copy-block";
import { Icon } from "@stackforge/ui/icon";

/** How to reach the apps from Claude or another assistant: the Organization's MCP address. */
export function Assistants(props: { mcp: { url: string; name: string } }) {
  return (
    <section className="fg-slab fg-ws-claude" aria-label="Your apps in Claude">
      <span className="fg-ws-mark" style={{ width: 32, height: 32 }}>
        <Icon icon={BubbleChatIcon} size={16} variant="mono" />
      </span>
      <b>Use your apps from Claude</b>
      <p className="fg-muted">
        One address for every app. Claude, or another assistant that speaks MCP, then sees and does
        what you can, nothing more.
      </p>
      <CopyBlock label="Address to add in Claude" value={props.mcp.url} />
      <CopyBlock
        label="Add it to Claude Code"
        prefix="$"
        value={`claude mcp add --transport http ${props.mcp.name} ${props.mcp.url}`}
      />
      <span className="fg-faint">
        In Claude: Settings, Connectors, Add custom connector. You sign in once with your work
        account.
      </span>
    </section>
  );
}
