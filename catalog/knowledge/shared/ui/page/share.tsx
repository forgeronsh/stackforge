// Who opens the page: the people it is shared with, then what its space gives.
import { Link01Icon } from "@forgeron/icons";
import { useAction, useQuery, type ResultOf } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { SelectMenu } from "@stackforge/ui/overlays";
import { Popover } from "@stackforge/ui/popover";

import type { Role } from "../../access.ts";
import { Ico } from "../bits.tsx";
import { Face, useNames } from "../names.tsx";
import { ROLE_NAMES, ROLE_OPTIONS, SubjectMark, useSubjects, WhoPicker } from "../who.tsx";
import { useWiki } from "../wiki.tsx";
import type { getAccess } from "../../../modules/spaces/index.ts";
import type { getPage, sharePage } from "../../../modules/pages/index.ts";

export type PageData = ResultOf<typeof getPage>;

export async function copyLink(): Promise<void> {
  await navigator.clipboard.writeText(window.location.href.split("#")[0]!);
}

function FromSpace({ id, name }: { id: string; name: string }) {
  const access = useQuery<typeof getAccess>("spaces.access", { space: id });
  const subjects = useSubjects();
  return (
    <>
      <div className="k-lab">From {name}</div>
      {(access.data ?? []).map((line) => (
        <div key={line.id} className="k-acc">
          <SubjectMark subject={line.subject} />
          <span className="k-cut">{subjects.name(line.subject)}</span>
          <span className="fg-faint k-acc-r">{ROLE_NAMES[line.role]}</span>
        </div>
      ))}
    </>
  );
}

export function Share({ data }: { data: PageData }) {
  const { page, shares, can } = data;
  const wiki = useWiki();
  const names = useNames();
  const share = useAction<typeof sharePage>("pages.share");
  const space = wiki.space(page.spaceId)?.space;
  const give = (person: string, role: Role | null, done: string) =>
    wiki.attempt(() => share.run({ page: page.id, person, role }), done);
  return (
    <Popover
      label="Share"
      width={360}
      align="end"
      trigger={
        <Button size="sm" variant="ghost" className="k-share-b">
          Share
        </Button>
      }
    >
      <div className="k-share">
        {can.govern ? (
          <WhoPicker
            label="Add a person"
            without={[page.ownerId, ...shares.map((s) => s.personId)]}
            onPick={(person) =>
              void give(person, "comment", `${names.name(person)} can open this page`)
            }
          />
        ) : null}
        <div className="k-acc">
          <Face id={page.ownerId} />
          <span className="k-cut">{names.name(page.ownerId)}</span>
          <span className="fg-faint k-acc-r">Owner</span>
        </div>
        {shares.map((line) => (
          <div key={line.id} className="k-acc">
            <Face id={line.personId} />
            <span className="k-cut k-grow">{names.name(line.personId)}</span>
            {can.govern ? (
              <SelectMenu
                variant="chip"
                label={`Access of ${names.name(line.personId)}`}
                value={line.role}
                onChange={(role) => {
                  const name = names.name(line.personId);
                  if (role === "none") void give(line.personId, null, `Taken back from ${name}`);
                  else if (role) void give(line.personId, role as Role, `Changed for ${name}`);
                }}
                options={[...ROLE_OPTIONS, { value: "none", label: "Remove" }]}
              />
            ) : (
              <span className="fg-faint k-acc-r">{ROLE_NAMES[line.role]}</span>
            )}
          </div>
        ))}
        {space ? <FromSpace id={space.id} name={space.name} /> : null}
        {page.status === "published" || page.spaceId === null ? null : (
          <p className="k-help">A draft shows only to those who can edit the space.</p>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="k-self"
          onClick={() => void wiki.attempt(copyLink, "Link copied")}
        >
          <Ico i={Link01Icon} />
          Copy link
        </Button>
      </div>
    </Popover>
  );
}
