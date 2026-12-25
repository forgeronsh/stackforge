/**
 * The setup of a new Organization, at `console.<domain>/orgs/<handle>/setup`: what its creation
 * form no longer asks. Three steps and an end, one decision each, every one with "Later": its
 * icon (its favicon and the mark of its switcher), the apps it starts with, the people it
 * invites; then Ready. On the left the step, on the right its hub as members will see it, drawn
 * again as the step changes. Built of the kit's classes (StepsBar, the onboarding block's option
 * cards, DropZone, the workspace's top bar and tiles), no inline style: the page's policy only
 * lets its own stylesheet and script in. The script only previews: the forms work without it.
 */
import {
  ArrowLeft01Icon,
  CheckmarkCircle02Icon,
  CircleIcon,
  Delete02Icon,
  Upload01Icon,
} from "@forgeron/icons";
import { Alert } from "@stackforge/ui/alert";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Field, Textarea } from "@stackforge/ui/form";
import { Icon } from "@stackforge/ui/icon";
import { Logo } from "@stackforge/ui/logo";
import { Select } from "@stackforge/ui/select";
import { StepsBar, Count } from "@stackforge/ui/trame-marks";
import { AppMark, WorkspaceTopBar } from "@stackforge/ui/blocks/workspace";
import type { ReactNode } from "react";
import { CONSOLE_CSS } from "./console-css.ts";
import { setupChecklist } from "./console-page.tsx";
import { doc } from "./console-ui.tsx";
import { FORGERON_ICON } from "./icon.ts";
import { Stamp, type StampName } from "./stamps.tsx";
import type { Rendered } from "./sign-in-page.tsx";

/** The steps, in order, as the `step` of the address names them. */
export const SETUP_STEPS = ["icon", "apps", "people", "ready"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
const LABELS: Record<SetupStep, string> = {
  icon: "Icon",
  apps: "Apps",
  people: "People",
  ready: "Ready",
};

/** Forgeron's apps offered to start with: the released ones can be ticked, the others say Soon. */
export const STARTERS: readonly {
  id: string;
  name: string;
  summary: string;
  stamp: StampName;
}[] = [
  { id: "forgeron.tasks", name: "Tasks", summary: "Issues, cycles and projects", stamp: "tasks" },
  {
    id: "forgeron.knowledge",
    name: "Knowledge",
    summary: "Pages and wikis of the team",
    stamp: "knowledge",
  },
  {
    id: "forgeron.people",
    name: "People",
    summary: "Who is who, time off, org chart",
    stamp: "people",
  },
  {
    id: "forgeron.requests",
    name: "Requests",
    summary: "Requests and approvals",
    stamp: "requests",
  },
  {
    id: "forgeron.helpdesk",
    name: "Helpdesk",
    summary: "Customers' questions, answered in time",
    stamp: "support-agent",
  },
];

/** One Organization as its setup shows it. */
export interface SetupView {
  handle: string;
  name: string;
  /** Whether it set an icon of its own. */
  icon: boolean;
  /** Where its members sign in: `https://<handle>.<domain>`. */
  signIn: string;
  /** Whether the account's own address is a member of it already. */
  joined: boolean;
  account: { name: string };
  /** The starters: `available` when released, `installed` when it has it. */
  apps: { id: string; available: boolean; installed: boolean }[];
  /** Its members, the account's own included, and the addresses invited and not yet in. */
  members: string[];
  invited: string[];
}

/**
 * The Organization's mark: its icon, or its initials on an ink key. Both are drawn, one hidden,
 * so the preview script can swap them when a file is chosen.
 */
function Mark({ view, size }: { view: SetupView; size: number }) {
  return (
    <span className="fc-mark" data-org-mark>
      <img
        alt=""
        width={size}
        height={size}
        data-org-img
        {...(view.icon ? { src: `/orgs/${view.handle}/icon` } : { hidden: true })}
      />
      <Avatar
        name={view.name}
        size={size}
        variant="ink"
        data-org-letters
        {...(view.icon ? { hidden: true } : {})}
      />
    </span>
  );
}

const Head = ({ title, lead }: { title: string; lead: string }) => (
  <div className="fg-b-col fc-setup-head">
    <h1 className="fg-b-h2">{title}</h1>
    <p className="fg-muted">{lead}</p>
  </div>
);

/** The foot of a step: Back, then Later and the step's own key. */
function Foot({ base, step, children }: { base: string; step: SetupStep; children: ReactNode }) {
  const at = SETUP_STEPS.indexOf(step);
  const back = SETUP_STEPS[at - 1];
  const next = SETUP_STEPS[at + 1];
  return (
    <div className="fg-foot fc-setup-foot">
      {back === undefined ? null : (
        <Button href={`${base}/setup?step=${back}`} size="sm" variant="ghost">
          <Icon icon={ArrowLeft01Icon} size={12} variant="mono" />
          Back
        </Button>
      )}
      <span className="fg-sp" />
      {next === undefined ? null : (
        <Button href={`${base}/setup?step=${next}`} size="sm" variant="ghost">
          Later
        </Button>
      )}
      {children}
    </div>
  );
}

const Go = ({
  children,
  ...rest
}: {
  children: ReactNode;
  formAction?: string;
  formEncType?: string;
}) => (
  <Button type="submit" size="sm" variant="primary" {...rest}>
    {children}
  </Button>
);

function IconStep({ view, base }: { view: SetupView; base: string }) {
  return (
    <form
      className="fg-wiz-p fc-setup-form"
      method="post"
      action={`${base}/setup/icon`}
      encType="multipart/form-data"
    >
      <Head
        title="Give it a face"
        lead="A square image your members recognise. It is the icon of every tab of the Organization and of its app switcher."
      />
      <div className="fc-setup-iconrow">
        <span className="fc-setup-big">
          <Mark view={view} size={72} />
        </span>
        <div className="fg-b-col fc-setup-iconside">
          <b>{view.icon ? "Your icon" : "Your initials, for now"}</b>
          <span className="fg-faint">PNG, JPEG, WebP or SVG, square, up to 256 KB.</span>
          {view.icon ? (
            <span>
              <Button
                type="submit"
                size="sm"
                variant="ghost"
                formAction={`${base}/setup/icon/remove`}
                formEncType="application/x-www-form-urlencoded"
              >
                <Icon icon={Delete02Icon} size={12} variant="mono" />
                Remove
              </Button>
            </span>
          ) : null}
        </div>
      </div>
      <label data-slot="drop-zone" className="fg-dropzone fc-setup-drop" data-drop>
        <Icon icon={Upload01Icon} size={24} className="fg-dropzone-icon" />
        <p className="fg-dropzone-title">Drop your icon here</p>
        <p className="fg-dropzone-text">Or choose an image on your computer.</p>
        <span data-slot="button" className="fg-btn fg-btn-secondary fg-btn-sm">
          Choose an image
        </span>
        <input
          type="file"
          name="icon"
          className="fg-sr"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          data-icon-input
        />
      </label>
      <Foot base={base} step="icon">
        <Go>Continue</Go>
      </Foot>
    </form>
  );
}

function AppsStep({ view, base }: { view: SetupView; base: string }) {
  return (
    <form className="fg-wiz-p fc-setup-form" method="post" action={`${base}/setup/apps`}>
      <Head
        title="Start with a few apps"
        lead="Forgeron's apps, sealed and ready. Hub and Administration are always there. You can add or remove apps later from the Marketplace."
      />
      <div className="fg-opts fc-setup-opts" role="group" aria-label="Apps to start with">
        {STARTERS.map((s) => {
          const state = view.apps.find((a) => a.id === s.id);
          const installed = state?.installed === true;
          const available = state?.available === true;
          const open = available && !installed;
          return (
            <label key={s.id} {...(open ? {} : { className: "fc-setup-off" })}>
              <input
                type="checkbox"
                name="app"
                value={s.id}
                data-app-box
                {...(available || installed ? { defaultChecked: true } : {})}
                {...(open ? {} : { disabled: true })}
              />
              <Stamp name={s.stamp} size={28} />
              <b>
                {s.name}
                {installed ? (
                  <Badge tone="success" variant="outline">
                    Installed
                  </Badge>
                ) : available ? null : (
                  <Badge variant="outline">Soon</Badge>
                )}
              </b>
              <span>{s.summary}</span>
            </label>
          );
        })}
      </div>
      <Foot base={base} step="apps">
        <Go>Continue</Go>
      </Foot>
    </form>
  );
}

function PeopleStep({ view, base }: { view: SetupView; base: string }) {
  return (
    <form className="fg-wiz-p fc-setup-form" method="post" action={`${base}/setup/people`}>
      <Head
        title="Bring your team"
        lead="Paste addresses, one or many. Each person gets a link by email, valid for 7 days, and signs in with a passkey."
      />
      <Field label="Email addresses" hint="Separate them by commas, spaces or new lines.">
        {(control) => (
          <Textarea
            {...control}
            name="emails"
            rows={4}
            placeholder="ada@company.com, grace@company.com"
            autoCapitalize="none"
            spellCheck={false}
          />
        )}
      </Field>
      <div className="fc-setup-role">
        <label className="fg-muted" htmlFor="setup-role">
          They join as
        </label>
        <Select
          id="setup-role"
          name="role"
          className="fc-setup-select"
          options={[
            { value: "member", label: "Member" },
            { value: "admin", label: "Admin" },
          ]}
        />
        <span className="fg-faint">An admin changes it later in Members.</span>
      </div>
      {view.invited.length === 0 ? null : (
        <p className="fg-faint">Invited already: {view.invited.join(", ")}.</p>
      )}
      <Foot base={base} step="people">
        <Go>Send invitations</Go>
      </Foot>
    </form>
  );
}

function ReadyStep({ view, base }: { view: SetupView; base: string }) {
  const list = setupChecklist({
    icon: view.icon,
    apps: view.apps,
    members: view.members.length,
    invited: view.invited.length,
  });
  return (
    <div className="fg-wiz-p fc-setup-form">
      <div className="fg-bempty fc-setup-ready">
        <Stamp name="success" size={72} />
        <b>{view.name} is ready</b>
        <p>
          Its address: <span className="fg-mono">{new URL(view.signIn).host}</span>
        </p>
      </div>
      <ul className="fc-setup-list">
        {list.map((c) => (
          <li key={c.label} {...(c.done ? { className: "fc-setup-done" } : {})}>
            <Icon icon={c.done ? CheckmarkCircle02Icon : CircleIcon} size={12} variant="mono" />
            <span className="fg-grow">{c.label}</span>
            {c.done || c.step === null ? null : (
              <a href={`${base}/setup?step=${c.step}`}>Do it now</a>
            )}
          </li>
        ))}
      </ul>
      <div className="fg-foot fc-setup-foot">
        <Button href={`${base}/setup?step=people`} size="sm" variant="ghost">
          <Icon icon={ArrowLeft01Icon} size={12} variant="mono" />
          Back
        </Button>
        <span className="fg-sp" />
        <Button href={base} size="sm" variant="ghost">
          Go to the console
        </Button>
        {view.joined ? (
          <Button href={`${view.signIn}/`} size="sm" variant="primary">
            Open {view.name}
          </Button>
        ) : (
          <form method="post" action={`${base}/join`}>
            <Go>Open {view.name}</Go>
          </form>
        )}
      </div>
    </div>
  );
}

/** The hub of the Organization in a browser window: the tab carries the favicon. */
function Preview({ view, step }: { view: SetupView; step: SetupStep }) {
  const host = new URL(view.signIn).host;
  // Its apps: the installed ones, and on the Apps step the ones ticked (the script follows the boxes).
  const shown = (a: SetupView["apps"][number]) => a.installed || (step === "apps" && a.available);
  const apps = STARTERS.filter((s) => view.apps.some((a) => a.id === s.id && shown(a)));
  const people = [...view.members, ...view.invited];
  const hl = (s: SetupStep) => (step === s ? " fc-hl" : "");
  const first = view.account.name.split(" ")[0] ?? view.account.name;
  return (
    <aside className="fc-setup-preview" aria-label={`Preview of ${view.name}`}>
      <div className="fg-slab fc-browser">
        <div className="fc-tabs">
          <span className="fc-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className={`fc-tab${hl("icon")}`}>
            <Mark view={view} size={14} />
            <span className="fc-tab-t">Hub · {view.name}</span>
          </span>
        </div>
        <div className="fc-url fg-mono">
          <span className="fg-faint">https://</span>
          {host}
        </div>
        <div className="fc-page">
          <WorkspaceTopBar
            switcher={
              <span className="fg-ws-switch">
                <Mark view={view} size={22} />
                <b>{view.name}</b>
              </span>
            }
            end={<Avatar name={view.account.name} size={22} />}
          />
          <div className="fc-hub">
            <div className="fg-ws-hello">
              <h2>Welcome, {first}</h2>
              <p>{view.name}</p>
            </div>
            <section className={`fc-sec${hl("apps")}`}>
              <div className="fg-ws-sec">Your apps</div>
              <div className="fg-ws-tiles fc-tiles">
                {apps.map((s) => (
                  <span className="fg-ws-app-tile" data-app-tile={s.id} key={s.id}>
                    <span className="fg-ws-tile-top">
                      <AppMark app={{ name: s.name }} size={32} />
                    </span>
                    <b>{s.name}</b>
                    <span className="fg-muted">{s.summary}</span>
                  </span>
                ))}
                <span className="fg-ws-app-tile">
                  <span className="fg-ws-tile-top">
                    <AppMark app={{ name: "Administration" }} size={32} system />
                    <Badge variant="outline">System app</Badge>
                  </span>
                  <b>Administration</b>
                  <span className="fg-muted">People, teams and apps</span>
                </span>
              </div>
            </section>
            <section className={`fc-sec${hl("people")}`}>
              <div className="fg-ws-sec">
                Members <Count value={people.length} />
              </div>
              <div className="fg-b-row">
                <span data-slot="avatar-group" role="group" className="fg-avatars">
                  {people.slice(0, 6).map((p, i) => (
                    <Avatar key={i} name={p} size={22} />
                  ))}
                </span>
                <span className="fg-faint">
                  {view.invited.length === 0
                    ? view.members.length > 1
                      ? `You and ${view.members.length - 1} more`
                      : "Only you, for now"
                    : `${view.invited.length} invited`}
                </span>
              </div>
            </section>
          </div>
        </div>
      </div>
    </aside>
  );
}

/** Placement only, every value a token: the kit draws the parts. */
const SETUP_EXTRA = `body{margin:0}.fc-setup{display:flex;flex-direction:column;min-height:100vh;background:var(--bg)}.fc-setup-bar{display:flex;align-items:center;gap:var(--space-2);height:48px;padding:0 var(--space-4);border-bottom:1px solid var(--line)}.fc-setup-bar .fg-ws-switch{text-decoration:none}.fc-setup-bar form{margin:0 0 0 auto}.fc-setup-split{flex:1;display:grid;grid-template-columns:minmax(0,480px) minmax(0,1fr)}.fc-setup-left{display:flex;flex-direction:column;gap:var(--space-4);padding:var(--space-6) var(--space-6) 0;border-right:1px solid var(--line)}.fc-setup-left>.fg-stepsbar{margin:0}.fc-setup-who{gap:var(--space-2)}.fc-setup-who .fg-b-col{gap:0}.fc-setup-who .fg-mono{font-size:12px}.fc-setup-form{flex:1}.fc-setup-head{gap:var(--space-1)}.fc-setup-head h1,.fc-setup-head p{margin:0}.fc-setup-foot{margin:auto calc(-1*var(--space-6)) 0;padding:var(--space-3) var(--space-6)}.fc-setup-foot form{margin:0}.fc-setup-iconrow{display:flex;align-items:center;gap:var(--space-4)}.fc-setup-big{display:inline-grid;padding:var(--space-1);border:1px dashed var(--line-strong);border-radius:var(--r3)}.fc-setup-iconside{gap:2px;align-items:flex-start}.fc-setup-drop{cursor:pointer}.fc-setup-drop:focus-within{outline:2px solid var(--ink);outline-offset:2px}.fc-setup-opts{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.fc-setup-opts label>.fc-stamp{grid-column:1}.fc-setup-opts b{display:inline-flex;align-items:center;gap:var(--space-2)}.fc-setup-off{cursor:default;opacity:.7}.fc-setup-role{display:flex;align-items:center;flex-wrap:wrap;gap:var(--space-2);font-size:13px}.fc-setup-select{width:auto;min-width:120px}.fc-setup-ready{padding:var(--space-4) 0 0}.fc-setup-ready p{margin:0}.fc-setup-list{display:grid;margin:0;padding:0;list-style:none}.fc-setup-list li{display:flex;align-items:center;gap:var(--space-2);min-height:36px;border-top:1px solid var(--line)}.fc-setup-done{color:var(--ink-3)}.fc-setup-done [data-slot="icon"]{color:var(--success)}.fc-mark{display:inline-grid;flex:none}.fc-mark>*{grid-area:1/1}.fc-mark img{object-fit:cover;border-radius:var(--r2)}.fc-mark [hidden]{display:none}.fc-mark-s img,.fc-mark-s .fg-avatar{width:14px;min-width:14px;height:14px;padding:0;font-size:7px;border-radius:var(--r1)}.fc-mark-m img,.fc-mark-m .fg-avatar{width:22px;min-width:22px;height:22px;padding:0}.fc-mark-l img,.fc-mark-l .fg-avatar{width:48px;min-width:48px;height:48px;padding:0;font-size:18px}.fc-mark-xl img,.fc-mark-xl .fg-avatar{width:72px;min-width:72px;height:72px;padding:0;font-size:26px;border-radius:var(--r3)}.fc-setup-preview{display:grid;align-content:center;padding:var(--space-6);background:var(--fill-1);overflow:hidden}.fc-browser{padding:0;gap:0;overflow:hidden}.fc-tabs{display:flex;align-items:flex-end;gap:var(--space-1);height:36px;padding:0 var(--space-2);background:var(--fill-2)}.fc-dots{display:inline-flex;gap:6px;align-self:center;margin-right:var(--space-2)}.fc-dots i{width:9px;height:9px;border-radius:var(--radius-full);background:var(--line-strong)}.fc-tab{display:inline-flex;align-items:center;gap:var(--space-2);max-width:220px;height:28px;padding:0 var(--space-2);border-radius:var(--r2) var(--r2) 0 0;background:var(--surface);font-size:12px}.fc-tab-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fc-url{padding:6px var(--space-3);border-bottom:1px solid var(--line);background:var(--surface);font-size:12px}.fc-page{height:480px;overflow:hidden;background:var(--bg)}.fc-page .fg-ws-top{position:static}.fc-hub{display:flex;flex-direction:column;gap:var(--space-6);padding:var(--space-6)}.fc-tiles{grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}.fc-tiles [hidden]{display:none}.fc-tilemark{width:32px;height:32px;font-size:14px}.fc-hl{outline:2px solid var(--warning);outline-offset:4px;border-radius:var(--r2)}.fc-tab.fc-hl{outline-offset:1px}@media (max-width:1000px){.fc-setup-split{grid-template-columns:minmax(0,1fr)}.fc-setup-left{border-right:0}.fc-setup-preview{display:none}}@media (max-width:560px){.fc-setup-opts{grid-template-columns:minmax(0,1fr)}.fc-setup-left{padding:var(--space-4) var(--space-4) 0}.fc-setup-foot{margin:auto calc(-1*var(--space-4)) 0}}`;

/** Previews a chosen icon and the ticked apps; the forms post the same without it. */
const SCRIPT = `(()=>{const input=document.querySelector("[data-icon-input]");const drop=document.querySelector("[data-drop]");const show=(src)=>{for(const m of document.querySelectorAll("[data-org-mark]")){const img=m.querySelector("[data-org-img]");const l=m.querySelector("[data-org-letters]");img.src=src;img.hidden=false;l.hidden=true}};if(input){input.addEventListener("change",()=>{const f=input.files&&input.files[0];if(!f)return;const r=new FileReader();r.addEventListener("load",()=>show(String(r.result)));r.readAsDataURL(f)});}if(drop&&input){drop.addEventListener("dragover",(e)=>{e.preventDefault();drop.classList.add("fg-dropzone-active")});drop.addEventListener("dragleave",()=>drop.classList.remove("fg-dropzone-active"));drop.addEventListener("drop",(e)=>{e.preventDefault();drop.classList.remove("fg-dropzone-active");if(e.dataTransfer&&e.dataTransfer.files.length>0){input.files=e.dataTransfer.files;input.dispatchEvent(new Event("change"))}})}for(const box of document.querySelectorAll("[data-app-box]")){box.addEventListener("change",()=>{const t=document.querySelector('[data-app-tile="'+box.value+'"]');if(t)t.hidden=!box.checked})}})();`;

/** The setup of one Organization at `step`. */
export function setupPage(
  view: SetupView,
  step: SetupStep,
  nonce: string,
  error?: string,
): Rendered {
  const base = `/orgs/${view.handle}`;
  const body = {
    icon: <IconStep view={view} base={base} />,
    apps: <AppsStep view={view} base={base} />,
    people: <PeopleStep view={view} base={base} />,
    ready: <ReadyStep view={view} base={base} />,
  }[step];
  const favicon = view.icon ? `/orgs/${view.handle}/icon` : FORGERON_ICON;
  return {
    status: error === undefined ? 200 : 400,
    html: doc(
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="referrer" content="same-origin" />
          <link rel="icon" href={favicon} />
          <title>{`Set up ${view.name} · Forgeron Cloud`}</title>
          <style nonce={nonce} dangerouslySetInnerHTML={{ __html: CONSOLE_CSS + SETUP_EXTRA }} />
        </head>
        <body>
          <div className="fc-setup">
            <header className="fc-setup-bar">
              <a className="fg-ws-switch" href="/">
                <Logo variant="symbol" size={22} />
                <b>Forgeron Cloud</b>
              </a>
              <form method="post" action={`${base}/setup/hide`}>
                <Button type="submit" size="sm" variant="ghost">
                  Skip setup
                </Button>
              </form>
            </header>
            <main className="fc-setup-split">
              <section className="fc-setup-left">
                <div className="fg-b-row fc-setup-who">
                  <Mark view={view} size={22} />
                  <div className="fg-b-col">
                    <b>{view.name}</b>
                    <span className="fg-faint fg-mono">{new URL(view.signIn).host}</span>
                  </div>
                </div>
                <StepsBar
                  steps={SETUP_STEPS.map((s) => LABELS[s])}
                  current={SETUP_STEPS.indexOf(step)}
                  aria-label="Steps"
                />
                {error === undefined ? null : <Alert tone="danger">{error}</Alert>}
                {body}
              </section>
              <Preview view={view} step={step} />
            </main>
          </div>
          <script nonce={nonce} dangerouslySetInnerHTML={{ __html: SCRIPT }} />
        </body>
      </html>,
    ),
  };
}
