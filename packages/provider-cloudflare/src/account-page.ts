/**
 * The card pages of `console.<domain>`, one step each: sign in with a passkey, create an account
 * (username, full name, mail address, then a passkey), prove the mail address by its code,
 * create an Organization; and the device steps of `stackforge login`. The console itself, once
 * there, is console-page.ts. Same page frame and policy as the sign-in, the kit's stylesheet of
 * the console.
 */
import { CONSOLE_CSS } from "./console-css.ts";
import {
  PASSKEY_ERROR,
  alert,
  escape,
  field,
  hint,
  key,
  lead,
  or,
  page,
  type Rendered,
} from "./sign-in-page.ts";

/**
 * The script of the account pages: the passkey keys (create an account, sign in), and the live
 * previews under the fields that name an address (`data-preview`, `data-slug`).
 */
const SCRIPT = `
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const bytes = (s) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const post = async (path, body) => {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}) });
  return r.json();
};
const error = document.getElementById("passkey-error");
const fail = (text) => {
  if (!error) return;
  const body = document.createElement("p");
  body.className = "fg-alert-body";
  body.textContent = text;
  error.className = "fg-alert fg-c-red";
  error.replaceChildren(body);
  error.hidden = false;
};
const next = JSON.parse(document.getElementById("continue")?.textContent ?? "{}").return ?? "/";
for (const input of document.querySelectorAll("[data-preview]")) {
  const out = document.getElementById(input.dataset.preview);
  const show = () => { out.textContent = input.value.trim().toLowerCase() || input.placeholder; };
  input.addEventListener("input", show);
  show();
}
for (const input of document.querySelectorAll("[data-slug]")) {
  const target = document.getElementById(input.dataset.slug);
  let typed = target.value !== "";
  target.addEventListener("input", () => { typed = target.value !== ""; });
  input.addEventListener("input", () => {
    if (typed) return;
    target.value = input.value.normalize("NFD").replace(/[^A-Za-z0-9]/g, "").toLowerCase()
      .replace(/^[0-9]+/, "").slice(0, 39);
    target.dispatchEvent(new Event("input"));
    typed = false;
  });
}
const REFUSED = { handle_taken: "This username is taken.", bad_handle: "Check the username.",
  bad_name: "Check your full name.", bad_email: "Check the mail address.",
  email_taken: "An account already uses this mail address." };
document.getElementById("account-create")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  try {
    const o = await post("/passkey/create/options", { handle: form.get("handle"),
      name: form.get("name"), email: form.get("email") });
    if (o.ok === false) return fail(REFUSED[o.reason] ?? "The account could not be created.");
    const c = await navigator.credentials.create({ publicKey: { challenge: bytes(o.challenge),
      rp: { id: o.rpId, name: "Forgeron Cloud" }, user: { id: bytes(o.user.id), name: o.user.name,
        displayName: o.user.displayName },
      pubKeyCredParams: o.algorithms.map((alg) => ({ type: "public-key", alg })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none", timeout: 120000 } });
    const r = await post("/passkey/create", { credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        attestationObject: b64(c.response.attestationObject) } } });
    if (r.ok) location.assign(r.next ?? "/"); else fail(REFUSED[r.reason] ?? "The account could not be created.");
  } catch { fail("No passkey was made. Try again: your browser asks for your face, fingerprint or PIN."); }
});
document.getElementById("passkey-sign-in")?.addEventListener("click", async () => {
  try {
    const o = await post("/passkey/sign-in/options");
    const c = await navigator.credentials.get({ publicKey: { challenge: bytes(o.challenge),
      rpId: o.rpId, userVerification: "required", timeout: 120000 } });
    const r = await post("/passkey/sign-in", { credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        authenticatorData: b64(c.response.authenticatorData), signature: b64(c.response.signature),
        userHandle: c.response.userHandle ? b64(c.response.userHandle) : null } } });
    if (r.ok) location.assign(next); else fail("This passkey did not sign you in.");
  } catch { fail("No passkey was used."); }
});
`;

const frame = (title: string, body: string, nonce: string, back = "/", heading = title) =>
  page(title, body, { app: null, return: back }, nonce, SCRIPT, heading, CONSOLE_CSS);

/** The steps of a new account, as the kit's StepsBar draws them. */
const STEPS = ["Account", "Email", "Organization"] as const;

const stepsBar = (current: number): string =>
  `<ol class="fg-stepsbar" aria-label="Steps">${STEPS.map(
    (step, i) =>
      `<li${i < current ? ' class="fg-done"' : i === current ? ' class="fg-on" aria-current="step"' : ""}><span aria-hidden="true">${i + 1}</span>${step}</li>`,
  ).join("")}</ol>`;

/** A link drawn as a key of the kit. */
const keyLink = (href: string, label: string, kind: "primary" | "secondary" = "secondary") =>
  `<a class="fg-btn fg-btn-${kind} fg-btn-lg" href="${escape(href)}">${escape(label)}</a>`;

/** Not signed in: a passkey, or a new account. `back` is where to go once in. */
export const welcomePage = (nonce: string, back: string): Rendered => ({
  status: 200,
  html: frame(
    "Forgeron Cloud",
    `${lead("Create your organization's apps and run them on Forgeron Cloud. A passkey signs you in: no password.")}
${key("Sign in with a passkey", "primary", 'type="button" id="passkey-sign-in"')}
${PASSKEY_ERROR}
${or("new here?")}
${keyLink("/sign-up", "Create an account")}`,
    nonce,
    back,
  ),
});

/** A new account: who you are, then a passkey. */
export const signUpPage = (nonce: string): Rendered => ({
  status: 200,
  html: frame(
    "Create your account",
    `${stepsBar(0)}
${lead("Three steps: your account, your mail address, your organization.")}
<form id="account-create">
${field(
  "handle",
  "Username",
  'name="handle" pattern="[a-z][a-z0-9\\-]{0,38}" maxlength="39" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="ely" data-preview="handle-preview" required autofocus',
  'Your name in Forgeron Cloud and in the terminal: <b>@<span id="handle-preview">ely</span></b>. Lowercase letters, digits and hyphens, starting with a letter.',
)}
${field(
  "name",
  "Full name",
  'name="name" maxlength="120" autocomplete="name" placeholder="Ely Delva" required',
  "As your colleagues know you. You can change it later.",
)}
${field(
  "email",
  "Work email",
  'name="email" type="email" maxlength="255" autocomplete="email" placeholder="name@company.com" required',
  "We send a code to check it. The organizations you create invite you at this address as their admin.",
)}
${PASSKEY_ERROR}
${key("Create a passkey and continue")}</form>
${hint('No password: your passkey is your face, your fingerprint or your device\'s PIN. Already have an account? <a href="/">Sign in</a>.')}`,
    nonce,
  ),
});

/** The code sent to the account's mail address, or the address to send one to. */
export const verifyEmailPage = (
  who: { email: string | null },
  nonce: string,
  message?: { error?: string; sent?: boolean },
): Rendered => ({
  status: message?.error === undefined ? 200 : 400,
  html: frame(
    "Check your mail",
    who.email === null
      ? `${stepsBar(1)}
${alert(message?.error)}
${lead("Add your work email: the organizations you create invite you there as their admin.")}
<form method="post" action="/email/send">
${field("email", "Work email", 'name="email" type="email" maxlength="255" autocomplete="email" placeholder="name@company.com" required autofocus')}
${key("Send me a code")}</form>`
      : `${stepsBar(1)}
${alert(message?.error)}
${lead(`${message?.sent === false ? "A code was sent" : "We sent a 6-digit code"} to <b>${escape(who.email)}</b>. Type it here to check the address.`)}
<form method="post" action="/email/verify">
${field("code", "Code", 'name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="6 digits" required autofocus', "It works once, for 10 minutes.")}
${key("Check my address")}</form>
${or("no mail?")}
<form method="post" action="/email/send"><input type="hidden" name="email" value="${escape(who.email)}">
${key("Send a new code", "secondary")}</form>
<form method="post" action="/email/send">
${field("other", "Use another address", 'name="email" type="email" maxlength="255" autocomplete="email" placeholder="name@company.com" required')}
${key("Send the code there", "secondary")}</form>`,
    nonce,
    "/",
    "Check your mail",
  ),
});

/** The base apps offered when an Organization is made: all ticked, an admin can remove them. */
const essentialsFields = (
  apps: { id: string; name: string; summary: string; available: boolean }[],
) =>
  apps.length === 0
    ? ""
    : `<fieldset class="fg-field" style="border:0;padding:0;margin:0 0 16px"><legend class="fg-field-label">Apps to start with</legend>
<input type="hidden" name="apps" value="1">
${apps
  .map(
    (a) =>
      `<label style="display:flex;gap:10px;align-items:flex-start;padding:6px 0"><input type="checkbox" name="app" value="${escape(a.id)}"${a.available ? " checked" : " disabled"}><span><b>${escape(a.name)}</b>${a.available ? "" : ' <span class="fg-field-hint">Soon</span>'}<br><span class="fg-field-hint">${escape(a.summary)}</span></span></label>`,
  )
  .join("\n")}
<p class="fg-field-hint">An admin can remove them, or add others, from the Marketplace in Administration.</p></fieldset>`;

/** A new Organization: its name, and the address its members sign in at. */
export const newOrganizationPage = (
  domain: string,
  nonce: string,
  options: {
    first: boolean;
    values?: { name: string; handle: string };
    error?: string;
    /** The Essentials offered: ticked when the app is released, "Soon" when it is not. */
    essentials?: { id: string; name: string; summary: string; available: boolean }[];
  },
): Rendered => ({
  status: options.error === undefined ? 200 : 400,
  html: frame(
    "Create an organization",
    `${options.first ? stepsBar(2) : ""}
${alert(options.error)}
${lead("An organization is your company or your team: its members, its apps, its data. You are its first admin.")}
<form method="post" action="/orgs/new" enctype="multipart/form-data">
${field(
  "org-name",
  "Organization name",
  `name="name" maxlength="100" autocomplete="organization" placeholder="Edicia" data-slug="org-handle" value="${escape(options.values?.name ?? "")}" required autofocus`,
  "As your members see it. You can change it later.",
)}
<div class="fg-field"><label class="fg-field-label" for="org-handle">Address</label>
<div role="group" class="fg-input-group"><input class="fg-input-group-control" id="org-handle" aria-describedby="org-handle-hint" name="handle" pattern="[a-z][a-z0-9]{0,38}" maxlength="39" autocapitalize="none" spellcheck="false" placeholder="edicia" data-preview="org-preview" value="${escape(options.values?.handle ?? "")}" required><div role="group" class="fg-input-group-addon" data-align="inline-end"><span class="fg-input-group-text">.${escape(domain)}</span></div></div>
<p class="fg-field-hint" id="org-handle-hint">Your members sign in at <b><span id="org-preview">edicia</span>.${escape(domain)}</b>, and each app gets its own address beside it. Lowercase letters and digits, starting with a letter: it cannot change.</p></div>
${field(
  "org-icon",
  "Icon (optional)",
  'name="icon" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml"',
  "Shown beside its name, and as the tab icon of its address. PNG, JPEG, WebP or SVG, 256 KB at most. You can change it later.",
)}
${essentialsFields(options.essentials ?? [])}
${key("Create the organization")}</form>
${options.first ? hint('You can also do it later, or from the terminal: <code>stackforge org create</code>. <a href="/">Later</a>') : hint('<a href="/">Back to the console</a>')}`,
    nonce,
  ),
});

/** The code `stackforge login` printed, typed here. */
export const deviceCodePage = (nonce: string, typed = "", error?: string): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: frame(
    "Sign in a device",
    `${alert(error)}
${lead("Type the code your terminal shows.")}
<form method="post" action="/device">
${field("code", "Code", `name="code" value="${escape(typed)}" autocomplete="off" autocapitalize="characters" maxlength="9" placeholder="XXXX-XXXX" required autofocus`)}
${key("Continue")}</form>`,
    nonce,
  ),
});

/** The device asking: its name and code, to approve or deny. */
export const deviceConfirmPage = (
  request: { name: string; userCode: string },
  nonce: string,
): Rendered => ({
  status: 200,
  html: frame(
    "Sign in a device",
    `${lead(
      `Only if you ran <code>stackforge login</code> and it shows <strong>${escape(
        `${request.userCode.slice(0, 4)}-${request.userCode.slice(4)}`,
      )}</strong>. It will deploy and seal apps as you.`,
    )}
<form method="post" action="/device/answer"><input type="hidden" name="code" value="${escape(request.userCode)}">
${key("Sign it in", "primary", 'type="submit" name="answer" value="approve"')}
${key("Deny", "secondary", 'type="submit" name="answer" value="deny"')}</form>`,
    nonce,
    "/",
    `Sign in ${request.name}?`,
  ),
});

export const deviceDonePage = (approved: boolean, nonce: string): Rendered => ({
  status: 200,
  html: frame(
    approved ? "Device signed in" : "Device denied",
    approved
      ? `${lead("Go back to your terminal: it goes on by itself.")}${hint('You can sign this device out from <a href="/account">your account</a> at any time.')}`
      : lead("The device was not signed in."),
    nonce,
  ),
});

/**
 * Sign in with Forgeron, the first time for an Organization: what it will know of the account,
 * and the choice. Never asked again for this Organization once given.
 */
export const authorizePage = (
  who: { name: string; handle: string; email: string },
  org: { handle: string; name: string },
  request: { state: string; challenge: string },
  nonce: string,
): Rendered => ({
  status: 200,
  html: frame(
    `Sign in to ${org.name}`,
    `${lead(
      `<strong>${escape(org.name)}</strong> (${escape(org.handle)}) will know your name and your proven address. Nothing else: not your other organizations, not your apps.`,
    )}
<p class="fg-muted">${escape(who.name)} · @${escape(who.handle)} · ${escape(who.email)}</p>
<form method="post" action="/authorize">
<input type="hidden" name="org" value="${escape(org.handle)}">
<input type="hidden" name="state" value="${escape(request.state)}">
<input type="hidden" name="challenge" value="${escape(request.challenge)}">
${key(`Continue as ${escape(who.name)}`, "primary", 'type="submit" name="answer" value="approve"')}
${key("Cancel", "secondary", 'type="submit" name="answer" value="deny"')}</form>
${hint("Only its members get in: being a Forgeron account opens no Organization by itself.")}`,
    nonce,
    "/",
    `Sign in to ${org.name} with Forgeron?`,
  ),
});
