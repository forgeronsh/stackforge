// How a space is set up: its name, who opens it, how its pages stay right.
import { page, z } from "@stackforge/sdk";
import { Link, useAction, useQuery, type PageProps } from "@stackforge/sdk/pages";
import { Switch } from "@stackforge/ui/controls";
import { Input } from "@stackforge/ui/form";
import { SelectMenu } from "@stackforge/ui/overlays";
import { Popover } from "@stackforge/ui/popover";
import { useState } from "react";

import type { Role } from "../../../../shared/access.ts";
import { Loading, Nothing } from "../../../../shared/ui/bits.tsx";
import { Face, useNames } from "../../../../shared/ui/names.tsx";
import { StampPicker } from "../../../../shared/ui/new-space.tsx";
import { Shell } from "../../../../shared/ui/shell.tsx";
import { Stamp } from "../../../../shared/ui/stamp.tsx";
import { ROLE_OPTIONS, SubjectMark, useSubjects, WhoPicker } from "../../../../shared/ui/who.tsx";
import { inWiki, useWiki } from "../../../../shared/ui/wiki.tsx";
import type { setAccess } from "../../actions/set-access.action.ts";
import type { getAccess } from "../../queries/get-access.query.ts";
import { HandOver } from "../parts/hand-over.tsx";
import { useSet, type Space } from "../parts/use-set.ts";

const MONTHS = [3, 6, 12, 24];

function Names({ space }: { space: Space }) {
  const set = useSet(space);
  const [drawing, setDrawing] = useState(false);
  const save = (key: "name" | "description", value: string) => {
    const text = value.trim();
    if (text !== space[key] && (text !== "" || key === "description")) set({ [key]: text });
  };
  return (
    <section>
      <div className="k-id">
        <Popover
          label="Drawing"
          width={264}
          open={drawing}
          onOpenChange={setDrawing}
          trigger={
            <button type="button" className="k-id-s" aria-label="Change the drawing">
              <Stamp id={space.stamp} size={48} />
            </button>
          }
        >
          <StampPicker
            value={space.stamp}
            onChange={(stamp) => {
              setDrawing(false);
              set({ stamp });
            }}
          />
        </Popover>
        <div>
          <Input
            key={space.name}
            aria-label="Name"
            maxLength={80}
            defaultValue={space.name}
            onBlur={(event) => save("name", event.target.value)}
          />
          <Input
            key={`about ${space.description}`}
            aria-label="What it holds"
            placeholder="What it holds, in one line"
            maxLength={300}
            defaultValue={space.description}
            onBlur={(event) => save("description", event.target.value)}
          />
        </div>
      </div>
    </section>
  );
}

function Opens({ space }: { space: Space }) {
  const wiki = useWiki();
  const names = useNames();
  const subjects = useSubjects();
  const access = useQuery<typeof getAccess>(
    "spaces.access",
    { space: space.id },
    { live: "pages" },
  );
  const give = useAction<typeof setAccess>("spaces.setAccess");
  const set = (subject: string, role: Role | null, before: Role | null) =>
    void wiki.attempt(
      () => give.run({ space: space.id, subject, role }),
      role === null ? `${subjects.name(subject)} removed` : undefined,
      () => give.run({ space: space.id, subject, role: before }),
    );
  const lines = access.data ?? [];
  return (
    <section>
      <div className="fg-ap-sec-h">Who can open it</div>
      <WhoPicker
        groups
        label="Add everyone, a team or a person"
        without={[space.ownerId, ...lines.map((l) => l.subject)]}
        onPick={(subject) => set(subject, "read", null)}
      />
      <div className="k-acc">
        <Face id={space.ownerId} />
        <span className="k-cut">{names.name(space.ownerId)}</span>
        <span className="fg-faint k-acc-r">Owner</span>
      </div>
      {lines.map(({ id, subject, role }) => (
        <div key={id} className="k-acc">
          <SubjectMark subject={subject} />
          <span className="k-cut k-grow">{subjects.name(subject)}</span>
          <SelectMenu
            variant="chip"
            label={`Access of ${subjects.name(subject)}`}
            value={role}
            options={[...ROLE_OPTIONS, { value: "none", label: "Remove" }]}
            onChange={(value) =>
              value && set(subject, value === "none" ? null : (value as Role), role)
            }
          />
        </div>
      ))}
    </section>
  );
}

function KeptRight({ space }: { space: Space }) {
  const names = useNames();
  const set = useSet(space);
  const months = [...new Set([...MONTHS, space.verifyMonths])].sort((a, b) => a - b);
  return (
    <section>
      <div className="fg-ap-sec-h">Keep it right</div>
      <div className="fg-ap-set">
        <div>
          <b>Ask the owner to check again</b>
          <small>After this time, a verified page says it needs a check.</small>
        </div>
        <SelectMenu
          label="Check again"
          value={String(space.verifyMonths)}
          onChange={(value) => value && set({ verifyMonths: Number(value) })}
          options={months.map((m) => ({
            value: String(m),
            label: m === 1 ? "Every month" : `Every ${m} months`,
          }))}
        />
      </div>
      <div className="fg-ap-set">
        <div>
          <b>A second person says yes</b>
          <small>{names.name(space.ownerId)} reads each new page before everyone sees it.</small>
        </div>
        <Switch
          aria-label="A second person says yes"
          checked={space.approval}
          onCheckedChange={(approval: boolean) => set({ approval })}
        />
      </div>
    </section>
  );
}

function Settings({ params }: PageProps<{ id: string }>) {
  const wiki = useWiki();
  const line = wiki.space(params.id);
  if (!line?.manages)
    return (
      <Shell title={<b>Settings</b>}>
        {wiki.ready ? (
          <Nothing
            scene="lost"
            title="These settings are closed to you"
            text="The owner of a space sets it up."
          />
        ) : (
          <Loading />
        )}
      </Shell>
    );
  const { space } = line;
  return (
    <Shell
      title={
        <>
          <span className="k-up-l">
            <Link to={`/s/${encodeURIComponent(space.id)}`}>{space.name}</Link>
            <i>/</i>
          </span>
          <b>Settings</b>
        </>
      }
    >
      <div className="fg-ap-scroll">
        <div className="fg-ap-col">
          <Names space={space} />
          <Opens space={space} />
          <KeptRight space={space} />
          <HandOver space={space} />
        </div>
      </div>
    </Shell>
  );
}

export const spaceSettingsPage = page(
  {
    name: "space-settings",
    path: "/s/:id/settings",
    title: "Settings",
    access: "read",
    params: z.object({ id: z.string().min(1).max(100) }),
  },
  inWiki(Settings),
);
