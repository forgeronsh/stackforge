// The person's account, first page: who they are for the Organization, and their theme.
import { page } from "@stackforge/sdk";
import { useLauncher, useTheme } from "@stackforge/sdk/pages";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Segmented } from "@stackforge/ui/controls";
import { Skeleton } from "@stackforge/ui/skeleton";

import { AccountFrame, Row } from "../../../../shared/ui/frame.tsx";

function Profile() {
  const launcher = useLauncher();
  const [theme, setTheme] = useTheme();
  const person = launcher?.person;
  return (
    <AccountFrame title="Profile">
      <div className="hub-id">
        {person ? (
          <>
            <Avatar name={person.name ?? person.email ?? ""} size={48} />
            <span>
              <b>{person.name ?? "No name yet"}</b>
              <span>{person.email}</span>
            </span>
          </>
        ) : (
          <>
            <Skeleton width={48} height={48} />
            <Skeleton width={180} height={20} />
          </>
        )}
      </div>
      <div>
        <Row title="Teams" help="They decide which apps are open to you.">
          {person?.teams.length === 0 ? <span className="hub-note">No team yet</span> : null}
          {person?.teams.map((team) => (
            <Badge key={team.id} variant="outline">
              {team.name}
            </Badge>
          ))}
        </Row>
        <Row title="Theme">
          <Segmented
            size="sm"
            label="Theme"
            value={theme}
            onChange={(value) => setTheme(value === "dark" ? "dark" : "light")}
            options={[
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </Row>
      </div>
      {launcher ? (
        <p className="hub-note">
          Your name and address come from {launcher.organization.name}. An admin changes them.
        </p>
      ) : null}
    </AccountFrame>
  );
}

export const account = page(
  { name: "account", path: "/account", title: "Your account", access: "read" },
  Profile,
);
