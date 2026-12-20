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
  BookOpen01Icon,
  CheckmarkCircle02Icon,
  CircleIcon,
  Delete02Icon,
  Note01Icon,
  Task01Icon,
  Upload01Icon,
  UserGroupIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { toSvg } from "@forgeron/icons/render";
import { CONSOLE_CSS, SETUP_CSS } from "./console-css.ts";
import { LOGO, setupChecklist } from "./console-page.ts";
import { FORGERON_ICON } from "./icon.ts";
import { escape, type Rendered } from "./sign-in-page.ts";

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
  icon: IconDefinition;
}[] = [
  { id: "forgeron.tasks", name: "Tasks", summary: "Issues, cycles and projects", icon: Task01Icon },
  {
    id: "forgeron.knowledge",
    name: "Knowledge",
    summary: "Pages and wikis of the team",
    icon: BookOpen01Icon,
  },
  {
    id: "forgeron.people",
    name: "People",
    summary: "Who is who, time off, org chart",
    icon: UserGroupIcon,
  },
  {
    id: "forgeron.requests",
    name: "Requests",
    summary: "Requests and approvals",
    icon: Note01Icon,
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

const icon = (definition: IconDefinition, size = 12) =>
  `<span data-slot="icon" class="fg-icon fc-i${size}">${toSvg(definition, { size, variant: "mono" })}</span>`;

const letters = (name: string) => {
  const words = name.split(/[\s._-]+/).filter(Boolean);
  return (
    words.length > 1
      ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`
      : (words[0] ?? "?").slice(0, 2)
  ).toUpperCase();
};

/**
 * The Organization's mark: its icon, or its initials on an ink key. Both are drawn, one hidden,
 * so the preview script can swap them when a file is chosen.
 */
const mark = (view: SetupView, size: "s" | "m" | "l" | "xl") => {
  const src = view.icon ? `/orgs/${view.handle}/icon` : "";
  return `<span class="fc-mark fc-mark-${size}" data-org-mark><img alt="" data-org-img${view.icon ? ` src="${escape(src)}"` : " hidden"}><span aria-hidden="true" data-slot="avatar" class="fg-avatar fg-avatar-ink" data-org-letters${view.icon ? " hidden" : ""}>${escape(letters(view.name))}</span></span>`;
};

const avatarOf = (name: string) => {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = (["vio", "green", "amber", "blue", "red"] as const)[h % 5] ?? "blue";
  return `<span aria-hidden="true" data-slot="avatar" class="fg-avatar fg-hue-${hue}">${escape(letters(name.split("@")[0] ?? name))}</span>`;
};

const stepsBar = (step: SetupStep) => {
  const at = SETUP_STEPS.indexOf(step);
  return `<ol data-slot="steps-bar" class="fg-stepsbar">${SETUP_STEPS.map(
    (s, i) =>
      `<li${i < at ? ' class="fg-done"' : i === at ? ' class="fg-on" aria-current="step"' : ""}><span aria-hidden="true">${i + 1}</span>${LABELS[s]}</li>`,
  ).join("")}</ol>`;
};

const head = (title: string, lead: string) =>
  `<div class="fg-b-col fc-setup-head"><h1 class="fg-b-h2">${escape(title)}</h1><p class="fg-muted">${lead}</p></div>`;

const button = (label: string, kind: "primary" | "secondary" | "ghost", attributes = "") =>
  `<button type="submit" data-slot="button" class="fg-btn fg-btn-${kind} fg-btn-sm"${attributes}>${label}</button>`;
const link = (href: string, label: string, kind: "primary" | "secondary" | "ghost") =>
  `<a href="${escape(href)}" data-slot="button" class="fg-btn fg-btn-${kind} fg-btn-sm">${label}</a>`;

/** The foot of a step: Back, then Later and the step's own key. */
function foot(base: string, step: SetupStep, key: string): string {
  const at = SETUP_STEPS.indexOf(step);
  const back = SETUP_STEPS[at - 1];
  const next = SETUP_STEPS[at + 1];
  return `<div class="fg-foot fc-setup-foot">${
    back === undefined
      ? ""
      : link(`${base}/setup?step=${back}`, `${icon(ArrowLeft01Icon)}Back`, "ghost")
  }<span class="fg-sp"></span>${next === undefined ? "" : link(`${base}/setup?step=${next}`, "Later", "ghost")}${key}</div>`;
}

function iconStep(view: SetupView, base: string): string {
  return `<form class="fg-wiz-p fc-setup-form" method="post" action="${base}/setup/icon" enctype="multipart/form-data">
${head("Give it a face", "A square image your members recognise. It is the icon of every tab of the Organization and of its app switcher.")}
<div class="fc-setup-iconrow"><span class="fc-setup-big">${mark(view, "xl")}</span>
<div class="fg-b-col fc-setup-iconside"><b>${view.icon ? "Your icon" : "Your initials, for now"}</b><span class="fg-faint">PNG, JPEG, WebP or SVG, square, up to 256 KB.</span>${
    view.icon
      ? `<span>${button(`${icon(Delete02Icon)}Remove`, "ghost", ` formaction="${base}/setup/icon/remove" formenctype="application/x-www-form-urlencoded"`)}</span>`
      : ""
  }</div></div>
<label data-slot="drop-zone" class="fg-dropzone fc-setup-drop" data-drop>${icon(Upload01Icon, 24).replace("fg-icon", "fg-icon fg-dropzone-icon")}<p class="fg-dropzone-title">Drop your icon here</p><p class="fg-dropzone-text">Or choose an image on your computer.</p><span data-slot="button" class="fg-btn fg-btn-secondary fg-btn-sm">Choose an image</span><input type="file" name="icon" class="fg-sr" accept="image/png,image/jpeg,image/webp,image/svg+xml" data-icon-input></label>
${foot(base, "icon", button("Continue", "primary"))}
</form>`;
}

function appsStep(view: SetupView, base: string): string {
  const cards = STARTERS.map((s) => {
    const state = view.apps.find((a) => a.id === s.id);
    const installed = state?.installed === true;
    const available = state?.available === true;
    const badge = installed
      ? ' <span data-slot="badge" class="fg-badge-outline fg-c-green">Installed</span>'
      : available
        ? ""
        : ' <span data-slot="badge" class="fg-badge-outline fg-c-gray">Soon</span>';
    return `<label class="${available && !installed ? "" : "fc-setup-off"}"><input type="checkbox" name="app" value="${escape(s.id)}" data-app-box${available || installed ? " checked" : ""}${available && !installed ? "" : " disabled"}>${icon(s.icon)}<b>${escape(s.name)}${badge}</b><span>${escape(s.summary)}</span></label>`;
  }).join("");
  return `<form class="fg-wiz-p fc-setup-form" method="post" action="${base}/setup/apps">
${head("Start with a few apps", "Forgeron's apps, sealed and ready. Hub and Administration are always there. You can add or remove apps later from the Marketplace.")}
<div class="fg-opts fc-setup-opts" role="group" aria-label="Apps to start with">${cards}</div>
${foot(base, "apps", button("Continue", "primary"))}
</form>`;
}

function peopleStep(view: SetupView, base: string): string {
  const waiting =
    view.invited.length === 0
      ? ""
      : `<p class="fg-faint">Invited already: ${view.invited.map(escape).join(", ")}.</p>`;
  return `<form class="fg-wiz-p fc-setup-form" method="post" action="${base}/setup/people">
${head("Bring your team", "Paste addresses, one or many. Each person gets a link by email, valid for 7 days, and signs in with a passkey.")}
<div class="fg-field"><label class="fg-field-label" for="setup-emails">Email addresses</label>
<textarea class="fg-input fg-textarea" id="setup-emails" name="emails" rows="4" placeholder="ada@company.com, grace@company.com" autocapitalize="none" spellcheck="false"></textarea>
<p class="fg-field-hint">Separate them by commas, spaces or new lines.</p></div>
<div class="fc-setup-role"><label class="fg-muted" for="setup-role">They join as</label><select class="fg-select fc-setup-select" id="setup-role" name="role"><option value="member" selected>Member</option><option value="admin">Admin</option></select><span class="fg-faint">An admin changes it later in Members.</span></div>
${waiting}
${foot(base, "people", button("Send invitations", "primary"))}
</form>`;
}

function readyStep(view: SetupView, base: string): string {
  const list = setupChecklist({
    icon: view.icon,
    apps: view.apps,
    members: view.members.length,
    invited: view.invited.length,
  })
    .map(
      (c) =>
        `<li${c.done ? ' class="fc-setup-done"' : ""}>${icon(c.done ? CheckmarkCircle02Icon : CircleIcon)}<span class="fg-grow">${escape(c.label)}</span>${c.done || c.step === null ? "" : `<a href="${base}/setup?step=${c.step}">Do it now</a>`}</li>`,
    )
    .join("");
  const open = view.joined
    ? link(`${view.signIn}/`, `Open ${escape(view.name)}`, "primary")
    : `<form method="post" action="${base}/join">${button(`Open ${escape(view.name)}`, "primary")}</form>`;
  return `<div class="fg-wiz-p fc-setup-form">
<div class="fg-bempty fc-setup-ready">${mark(view, "l")}<b>${escape(view.name)} is ready</b><p>Its address: <span class="fg-mono">${escape(new URL(view.signIn).host)}</span></p></div>
<ul class="fc-setup-list">${list}</ul>
<div class="fg-foot fc-setup-foot">${link(`${base}/setup?step=people`, `${icon(ArrowLeft01Icon)}Back`, "ghost")}<span class="fg-sp"></span>${link(base, "Go to the console", "ghost")}${open}</div>
</div>`;
}

/** The hub of the Organization in a browser window: the tab carries the favicon. */
function preview(view: SetupView, step: SetupStep): string {
  const host = new URL(view.signIn).host;
  // Its apps: the installed ones, and on the Apps step the ones ticked (the script follows the boxes).
  const shown = (a: SetupView["apps"][number]) => a.installed || (step === "apps" && a.available);
  const tiles = [
    ...STARTERS.filter((s) => view.apps.some((a) => a.id === s.id && shown(a))).map((s) => {
      return `<span class="fg-ws-app-tile" data-app-tile="${escape(s.id)}"><span class="fg-ws-tile-top"><span class="fg-ws-mark fc-tilemark" aria-hidden="true">${escape(s.name[0] ?? "")}</span></span><b>${escape(s.name)}</b><span class="fg-muted">${escape(s.summary)}</span></span>`;
    }),
    `<span class="fg-ws-app-tile"><span class="fg-ws-tile-top"><span class="fg-ws-mark fg-ws-mark-sys fc-tilemark" aria-hidden="true">A</span><span data-slot="badge" class="fg-badge-outline fg-c-gray">System app</span></span><b>Administration</b><span class="fg-muted">People, teams and apps</span></span>`,
  ];
  const people = [...view.members, ...view.invited];
  const hl = (s: SetupStep) => (step === s ? " fc-hl" : "");
  return `<aside class="fc-setup-preview" aria-label="Preview of ${escape(view.name)}">
<div class="fg-slab fc-browser">
<div class="fc-tabs"><span class="fc-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="fc-tab${hl("icon")}">${mark(view, "s")}<span class="fc-tab-t">Hub · ${escape(view.name)}</span></span></div>
<div class="fc-url fg-mono"><span class="fg-faint">https://</span>${escape(host)}</div>
<div class="fc-page">
<header class="fg-ws-top"><span class="fg-ws-switch">${mark(view, "m")}<b>${escape(view.name)}</b></span><span class="fg-ws-top-end">${avatarOf(view.account.name)}</span></header>
<div class="fc-hub">
<div class="fg-ws-hello"><h2>Welcome, ${escape(view.account.name.split(" ")[0] ?? view.account.name)}</h2><p>${escape(view.name)}</p></div>
<section class="fc-sec${hl("apps")}"><div class="fg-ws-sec">Your apps</div><div class="fg-ws-tiles fc-tiles">${tiles.join("")}</div></section>
<section class="fc-sec${hl("people")}"><div class="fg-ws-sec">Members <span data-slot="count" class="fg-count">${people.length}</span></div><div class="fg-b-row"><span data-slot="avatar-group" role="group" class="fg-avatars">${people
    .slice(0, 6)
    .map(avatarOf)
    .join(
      "",
    )}</span><span class="fg-faint">${view.invited.length === 0 ? (view.members.length > 1 ? `You and ${view.members.length - 1} more` : "Only you, for now") : `${view.invited.length} invited`}</span></div></section>
</div></div></div></aside>`;
}

/** Placement only, every value a token: the kit draws the parts. */
const SETUP_EXTRA = `body{margin:0}.fc-setup{display:flex;flex-direction:column;min-height:100vh;background:var(--bg)}.fc-setup-bar{display:flex;align-items:center;gap:var(--space-2);height:48px;padding:0 var(--space-4);border-bottom:1px solid var(--line)}.fc-setup-bar .fg-ws-switch{text-decoration:none}.fc-setup-bar form{margin:0 0 0 auto}.fc-logo{display:inline-grid;place-items:center;width:22px;height:22px;color:var(--ink)}.fc-setup-split{flex:1;display:grid;grid-template-columns:minmax(0,480px) minmax(0,1fr)}.fc-setup-left{display:flex;flex-direction:column;gap:var(--space-4);padding:var(--space-6) var(--space-6) 0;border-right:1px solid var(--line)}.fc-setup-left>.fg-stepsbar{margin:0}.fc-setup-who{gap:var(--space-2)}.fc-setup-who .fg-b-col{gap:0}.fc-setup-who .fg-mono{font-size:12px}.fc-setup-form{flex:1}.fc-setup-head{gap:var(--space-1)}.fc-setup-head h1,.fc-setup-head p{margin:0}.fc-setup-foot{margin:auto calc(-1*var(--space-6)) 0;padding:var(--space-3) var(--space-6)}.fc-setup-foot form{margin:0}.fc-i12{width:12px;height:12px}.fc-i24{width:24px;height:24px}.fc-setup-iconrow{display:flex;align-items:center;gap:var(--space-4)}.fc-setup-big{display:inline-grid;padding:var(--space-1);border:1px dashed var(--line-strong);border-radius:var(--r3)}.fc-setup-iconside{gap:2px;align-items:flex-start}.fc-setup-drop{cursor:pointer}.fc-setup-drop:focus-within{outline:2px solid var(--ink);outline-offset:2px}.fc-setup-opts{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.fc-setup-opts label>[data-slot="icon"]{grid-column:1}.fc-setup-opts b{display:inline-flex;align-items:center;gap:var(--space-2)}.fc-setup-off{cursor:default;opacity:.7}.fc-setup-role{display:flex;align-items:center;flex-wrap:wrap;gap:var(--space-2);font-size:13px}.fc-setup-select{width:auto;min-width:120px}.fc-setup-ready{padding:var(--space-4) 0 0}.fc-setup-ready p{margin:0}.fc-setup-list{display:grid;margin:0;padding:0;list-style:none}.fc-setup-list li{display:flex;align-items:center;gap:var(--space-2);min-height:36px;border-top:1px solid var(--line)}.fc-setup-done{color:var(--ink-3)}.fc-setup-done [data-slot="icon"]{color:var(--success)}.fc-mark{display:inline-grid;flex:none}.fc-mark>*{grid-area:1/1}.fc-mark img{object-fit:cover;border-radius:var(--r2)}.fc-mark [hidden]{display:none}.fc-mark-s img,.fc-mark-s .fg-avatar{width:14px;min-width:14px;height:14px;padding:0;font-size:7px;border-radius:var(--r1)}.fc-mark-m img,.fc-mark-m .fg-avatar{width:22px;min-width:22px;height:22px;padding:0}.fc-mark-l img,.fc-mark-l .fg-avatar{width:48px;min-width:48px;height:48px;padding:0;font-size:18px}.fc-mark-xl img,.fc-mark-xl .fg-avatar{width:72px;min-width:72px;height:72px;padding:0;font-size:26px;border-radius:var(--r3)}.fc-setup-preview{display:grid;align-content:center;padding:var(--space-6);background:var(--fill-1);overflow:hidden}.fc-browser{padding:0;gap:0;overflow:hidden}.fc-tabs{display:flex;align-items:flex-end;gap:var(--space-1);height:36px;padding:0 var(--space-2);background:var(--fill-2)}.fc-dots{display:inline-flex;gap:6px;align-self:center;margin-right:var(--space-2)}.fc-dots i{width:9px;height:9px;border-radius:var(--radius-full);background:var(--line-strong)}.fc-tab{display:inline-flex;align-items:center;gap:var(--space-2);max-width:220px;height:28px;padding:0 var(--space-2);border-radius:var(--r2) var(--r2) 0 0;background:var(--surface);font-size:12px}.fc-tab-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fc-url{padding:6px var(--space-3);border-bottom:1px solid var(--line);background:var(--surface);font-size:12px}.fc-page{height:480px;overflow:hidden;background:var(--bg)}.fc-page .fg-ws-top{position:static}.fc-hub{display:flex;flex-direction:column;gap:var(--space-6);padding:var(--space-6)}.fc-tiles{grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}.fc-tiles [hidden]{display:none}.fc-tilemark{width:32px;height:32px;font-size:14px}.fc-hl{outline:2px solid var(--warning);outline-offset:4px;border-radius:var(--r2)}.fc-tab.fc-hl{outline-offset:1px}@media (max-width:1000px){.fc-setup-split{grid-template-columns:minmax(0,1fr)}.fc-setup-left{border-right:0}.fc-setup-preview{display:none}}@media (max-width:560px){.fc-setup-opts{grid-template-columns:minmax(0,1fr)}.fc-setup-left{padding:var(--space-4) var(--space-4) 0}.fc-setup-foot{margin:auto calc(-1*var(--space-4)) 0}}`;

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
    icon: () => iconStep(view, base),
    apps: () => appsStep(view, base),
    people: () => peopleStep(view, base),
    ready: () => readyStep(view, base),
  }[step]();
  const alert =
    error === undefined
      ? ""
      : `<div role="alert" data-slot="alert" class="fg-alert fg-c-red"><p class="fg-alert-body">${escape(error)}</p></div>`;
  const favicon = view.icon ? `/orgs/${view.handle}/icon` : FORGERON_ICON;
  return {
    status: error === undefined ? 200 : 400,
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<link rel="icon" href="${escape(favicon)}">
<title>Set up ${escape(view.name)} · Forgeron Cloud</title><style nonce="${nonce}">${CONSOLE_CSS}${SETUP_CSS}${SETUP_EXTRA}</style></head>
<body><div class="fc-setup">
<header class="fc-setup-bar"><a class="fg-ws-switch" href="/">${LOGO}<b>Forgeron Cloud</b></a><form method="post" action="${base}/setup/hide">${button("Skip setup", "ghost")}</form></header>
<main class="fc-setup-split">
<section class="fc-setup-left">
<div class="fg-b-row fc-setup-who">${mark(view, "m")}<div class="fg-b-col"><b>${escape(view.name)}</b><span class="fg-faint fg-mono">${escape(new URL(view.signIn).host)}</span></div></div>
${stepsBar(step)}
${alert}
${body}
</section>
${preview(view, step)}
</main></div>
<script nonce="${nonce}">${SCRIPT}</script></body></html>`,
  };
}
