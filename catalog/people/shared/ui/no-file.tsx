// Home of an account that nobody in the directory is linked to yet.
import { navigate } from "@stackforge/sdk/pages";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Page } from "./shell.tsx";
import { useApp, useRun } from "./store.tsx";
import type { addMembers } from "../../modules/directory/index.ts";

export function NoFile() {
  const app = useApp();
  const add = useRun<typeof addMembers>("directory.addMembers");
  return (
    <Page title="Home">
      {app.hr ? (
        <EmptyView
          scene="parts"
          title={app.list.length === 0 ? "Start with your team" : "You are not in the directory"}
          text="Add the members of the Organization, then say who does what and who leads whom."
          action={
            <Button
              variant="primary"
              disabled={add.pending}
              onClick={() =>
                add.run({}, ({ added }) => {
                  app.say(added === 1 ? "1 person added" : `${added} people added`);
                  navigate("/people");
                })
              }
            >
              Add the members
            </Button>
          }
        />
      ) : (
        <EmptyView
          scene="search"
          title="You are not in the directory yet"
          text="Ask HR to add you: your time off and your documents show here after that."
        />
      )}
    </Page>
  );
}
