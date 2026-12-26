// AI access: the address people give their assistant, and the assistants that are connected.
import { page } from "@stackforge/sdk";
import { navigate, useAction, useQuery } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { useToast } from "@stackforge/ui/overlays";

import { dayIn, nameOf } from "../../../../shared/ui/org.ts";
import { Block, Row } from "../../../../shared/ui/parts.tsx";
import { Empty } from "../../../../shared/ui/patterns.tsx";
import { Administration, Page, useChange, useHere } from "../../../../shared/ui/shell.tsx";
import type { disconnectAssistant } from "../../actions/disconnect-assistant.action.ts";
import type { listAssistants } from "../../queries/list-assistants.query.ts";

function Address({ url }: { url: string }) {
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.add({ title: "Address copied", type: "success" });
    } catch {
      toast.add({ title: "Could not copy: select the address instead", type: "danger" });
    }
  };
  return (
    <Block
      title="Address"
      about="People add it to Claude, ChatGPT or another assistant, then sign in. It sees and does what the person can, never more."
    >
      <Row
        title={<span className="fg-mono">{url}</span>}
        end={
          <Button size="sm" onClick={() => void copy()}>
            Copy
          </Button>
        }
      />
    </Block>
  );
}

function Ai() {
  const { org, launcher } = useHere();
  const change = useChange();
  const assistants = useQuery<typeof listAssistants>("security.assistants", {});
  const disconnect = useAction<typeof disconnectAssistant>("security.disconnectAssistant");
  const list = assistants.data?.connections;
  return (
    <Page title="AI access">
      {launcher?.mcp ? <Address url={launcher.mcp.url} /> : null}
      <Block title="Connected now">
        {assistants.error ? <p className="ad-hint">{assistants.error.message}</p> : null}
        {list?.map((c) => {
          const who = nameOf(org, c.person);
          return (
            <Row
              key={c.id}
              mark={<Avatar name={who} size={24} />}
              title={`${c.client}, ${who}`}
              text={`Last used ${dayIn(c.last_used_at)}`}
              onClick={() => navigate(`/members/${c.person}`)}
              end={
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void change(
                      () => disconnect.run({ connection: c.id }),
                      `${c.client} of ${who} is disconnected`,
                    )
                  }
                >
                  Disconnect
                </Button>
              }
            />
          );
        })}
        {list?.length === 0 ? (
          <Empty
            scene="tray"
            title="No assistant yet"
            text="It shows here once someone connects theirs."
          />
        ) : null}
      </Block>
    </Page>
  );
}

export const aiPage = page({ name: "ai", path: "/ai", title: "AI access", access: "read" }, () => (
  <Administration title="AI access">
    <Ai />
  </Administration>
));
