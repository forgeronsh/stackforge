// How a member reaches their apps from Claude or another assistant: the Organization's one MCP
// address, and the command that adds it to Claude Code.
import { page } from "@stackforge/sdk";
import { useLauncher } from "@stackforge/sdk/pages";
import { CopyBlock } from "@stackforge/ui/copy-block";

import { AccountFrame } from "../../../../shared/ui/frame.tsx";

function Claude() {
  const launcher = useLauncher();
  const mcp = launcher?.mcp;
  return (
    <AccountFrame title="Claude">
      {mcp ? (
        <>
          <p className="hub-lead">
            Add one address, and Claude can use your apps. It sees and does what you can, nothing
            more.
          </p>
          <CopyBlock label="Address to add in Claude" value={mcp.url} />
          <CopyBlock
            label="In Claude Code"
            prefix="$"
            value={`claude mcp add --transport http ${mcp.name} ${mcp.url}`}
          />
          <p className="hub-note">
            In Claude: Settings, Connectors, Add custom connector. You sign in once with your work
            account.
          </p>
        </>
      ) : launcher ? (
        <p className="hub-lead">{launcher.organization.name} has no address for Claude yet.</p>
      ) : null}
    </AccountFrame>
  );
}

export const claude = page(
  { name: "claude", path: "/account/claude", title: "Claude", access: "read" },
  Claude,
);
