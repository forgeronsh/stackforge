// How a member reaches the apps from Claude or another assistant: the Organization's one MCP
// address, and the command that adds it to Claude Code.
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CopyBlock } from "@forgeron/ui";

/** How to reach the apps from Claude or another assistant: the Organization's MCP address. */
export function Assistants(props: { mcp: { url: string; name: string } }) {
  return (
    <section className="hb-assistants">
      <h2 className="hb-section">Your apps in Claude</h2>
      <Card>
        <CardHeader>
          <CardTitle>One address for every app</CardTitle>
          <CardDescription>
            Add it to Claude as a custom connector, or to another assistant that speaks MCP. You
            sign in with your work account; the assistant then sees and does what you can.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="hb-stack">
            <CopyBlock label="MCP address" value={props.mcp.url} />
            <CopyBlock
              label="Add it to Claude Code"
              prefix="$"
              value={`claude mcp add --transport http ${props.mcp.name} ${props.mcp.url}`}
            />
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
