/**
 * The pages of the sign-in address (`sign-in.<org>.<domain>`): an address, a code by mail, a
 * passkey. Plain HTML that works without script, except the passkey, which needs WebAuthn. Every
 * page is served with a strict Content Security Policy: its one script and style carry a nonce.
 */

export const escape = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

/** Where the person was going: kept through every form. */
export interface Continue {
  app: string | null;
  return: string;
}

const hidden = (go: Continue): string =>
  (go.app === null ? "" : `<input type="hidden" name="app" value="${escape(go.app)}">`) +
  `<input type="hidden" name="return" value="${escape(go.return)}">`;

/** The address to go on to once signed in. */
export const continueUrl = (go: Continue): string => {
  if (go.app === null) return "/";
  const params = new URLSearchParams({ app: go.app, return: go.return });
  return `/?${params.toString()}`;
};

const STYLE = `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: Canvas; }
main { width: min(22rem, 100% - 2rem); }
h1 { font-size: 1.25rem; margin: 0 0 .25rem; }
p { color: GrayText; margin: 0 0 1.25rem; line-height: 1.4; }
form, .actions { display: grid; gap: .75rem; margin: 0 0 .75rem; }
label { font-size: .875rem; }
input { font: inherit; padding: .625rem .75rem; border: 1px solid GrayText; border-radius: .5rem; }
button { font: inherit; padding: .625rem .75rem; border-radius: .5rem; border: 1px solid GrayText;
  background: CanvasText; color: Canvas; cursor: pointer; }
button.quiet, a.quiet { background: transparent; color: CanvasText; text-align: center; }
.or { text-align: center; margin: .75rem 0; }
.error { color: #c0392b; }
[hidden] { display: none; }
`;

/** The script of the passkey buttons: WebAuthn, then the JSON calls of the sign-in. */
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
const fail = (text) => { if (error) { error.textContent = text; error.hidden = false; } };
const go = JSON.parse(document.getElementById("continue")?.textContent ?? "{}");
document.getElementById("passkey-sign-in")?.addEventListener("click", async () => {
  try {
    const o = await post("/passkey/sign-in/options");
    const c = await navigator.credentials.get({ publicKey: { challenge: bytes(o.challenge),
      rpId: o.rpId, userVerification: "required", timeout: 120000 } });
    const r = await post("/passkey/sign-in", { ...go, credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        authenticatorData: b64(c.response.authenticatorData), signature: b64(c.response.signature),
        userHandle: c.response.userHandle ? b64(c.response.userHandle) : null } } });
    if (r.ok) location.assign(r.next); else fail("This passkey did not sign you in. Use a code by mail.");
  } catch { fail("No passkey was used. Use a code by mail."); }
});
document.getElementById("passkey-add")?.addEventListener("click", async () => {
  try {
    const o = await post("/passkey/register/options");
    const c = await navigator.credentials.create({ publicKey: { challenge: bytes(o.challenge),
      rp: { id: o.rpId, name: o.rpName }, user: { id: bytes(o.user.id), name: o.user.name,
        displayName: o.user.displayName },
      pubKeyCredParams: o.algorithms.map((alg) => ({ type: "public-key", alg })),
      excludeCredentials: o.exclude.map((id) => ({ type: "public-key", id: bytes(id) })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none", timeout: 120000 } });
    const r = await post("/passkey/register", { credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        attestationObject: b64(c.response.attestationObject) } } });
    if (r.ok) location.assign(go.next ?? "/"); else fail("This passkey could not be added.");
  } catch { fail("No passkey was added."); }
});
`;

export function page(
  title: string,
  body: string,
  go: Continue | null,
  nonce: string,
  script: string = SCRIPT,
): string {
  const data =
    go === null
      ? "{}"
      : JSON.stringify({ ...go, next: continueUrl(go) }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escape(title)}</title><style nonce="${nonce}">${STYLE}</style></head>
<body><main>${body}</main>
<script type="application/json" id="continue">${data}</script>
<script nonce="${nonce}">${script}</script></body></html>`;
}

export interface Rendered {
  status: number;
  html: string;
}

/** The first page: a passkey, or an address to send a code to. */
export const signInPage = (org: string, go: Continue, nonce: string, error?: string): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: page(
    "Sign in",
    `<h1>Sign in to ${escape(org)}</h1>
<p>Use your passkey, or get a code by mail.</p>
<div class="actions"><button type="button" id="passkey-sign-in">Sign in with a passkey</button></div>
<p class="error" id="passkey-error" hidden></p>
<div class="or">or</div>
<form method="post" action="/code">${hidden(go)}
<label for="email">Work email</label>
<input id="email" name="email" type="email" autocomplete="username webauthn" required>
${error === undefined ? "" : `<p class="error">${escape(error)}</p>`}
<button class="quiet" type="submit">Send me a code</button></form>`,
    go,
    nonce,
  ),
});

/** After an address: the code, which reads the same whether the address is a member or not. */
export const codePage = (email: string, go: Continue, nonce: string, error?: string): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: page(
    "Check your mail",
    `<h1>Check your mail</h1>
<p>If ${escape(email)} belongs to a member, a 6-digit code is on its way. It works for 10 minutes.</p>
<form method="post" action="/verify">${hidden(go)}
<input type="hidden" name="email" value="${escape(email)}">
<label for="code">Code</label>
<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus>
${error === undefined ? "" : `<p class="error">${escape(error)}</p>`}
<button type="submit">Sign in</button></form>
<a class="quiet" href="${escape(`/?${new URLSearchParams({ ...(go.app === null ? {} : { app: go.app }), return: go.return }).toString()}`)}">Use another address</a>`,
    go,
    nonce,
  ),
});

/** Signed in by a code, without a passkey yet: one is offered, never required. */
export const offerPasskeyPage = (name: string, go: Continue, nonce: string): Rendered => ({
  status: 200,
  html: page(
    "Add a passkey",
    `<h1>Welcome, ${escape(name)}</h1>
<p>Next time, sign in with your face, your fingerprint or your device's PIN: add a passkey.</p>
<div class="actions"><button type="button" id="passkey-add">Add a passkey</button></div>
<p class="error" id="passkey-error" hidden></p>
<form method="get" action="/">${hidden(go)}<button class="quiet" type="submit">Not now</button></form>`,
    go,
    nonce,
  ),
});

/** The sign-in address, opened while signed in and going nowhere. */
export const signedInPage = (
  who: { name: string; email: string; passkeys: number },
  nonce: string,
): Rendered => ({
  status: 200,
  html: page(
    "Signed in",
    `<h1>${escape(who.name)}</h1>
<p>Signed in as ${escape(who.email)}. ${who.passkeys === 0 ? "No passkey yet." : `${who.passkeys} passkey${who.passkeys === 1 ? "" : "s"}.`}</p>
<div class="actions"><button type="button" id="passkey-add" class="quiet">Add a passkey</button></div>
<p class="error" id="passkey-error" hidden></p>
<form method="post" action="/sign-out"><button type="submit">Sign out</button></form>`,
    { app: null, return: "/" },
    nonce,
  ),
});

/** An invitation's link: the invited address, and a name to give. */
export const invitePage = (
  org: string,
  invitation: { email: string; token: string },
  nonce: string,
): Rendered => ({
  status: 200,
  html: page(
    "Join",
    `<h1>Join ${escape(org)}</h1>
<p>You are invited as ${escape(invitation.email)}.</p>
<form method="post" action="/invite">
<input type="hidden" name="token" value="${escape(invitation.token)}">
<label for="name">Your name</label>
<input id="name" name="name" autocomplete="name" maxlength="100" required autofocus>
<button type="submit">Join</button></form>`,
    null,
    nonce,
  ),
});

/** A link that is not, or no longer, an invitation: it reads the same whatever the reason. */
export const inviteGonePage = (nonce: string): Rendered => ({
  status: 410,
  html: page(
    "Invitation",
    `<h1>This invitation cannot be used</h1>
<p>It was already used, withdrawn, or is more than seven days old. Ask the person who invited you for a new one.</p>
<a class="quiet" href="/">Sign in</a>`,
    null,
    nonce,
  ),
});

export const signedOutPage = (nonce: string): Rendered => ({
  status: 200,
  html: page(
    "Signed out",
    `<h1>Signed out</h1><p>You are signed out of every app of this Organization.</p>
<a class="quiet" href="/">Sign in again</a>`,
    null,
    nonce,
  ),
});
