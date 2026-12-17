/**
 * The pages of `account.<domain>`: create a developer account or sign in with a passkey, then
 * approve the device of a `stackforge login`. Same page frame and policy as the sign-in.
 */
import { escape, page, type Rendered } from "./sign-in-page.ts";

/** The passkey buttons of the account pages: create, or sign in. */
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
const next = JSON.parse(document.getElementById("continue")?.textContent ?? "{}").return ?? "/";
document.getElementById("account-create")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  try {
    const o = await post("/passkey/create/options", { handle: form.get("handle"), name: form.get("name") });
    if (o.ok === false) return fail(o.reason === "handle_taken" ? "This handle is taken." : "Check your name.");
    const c = await navigator.credentials.create({ publicKey: { challenge: bytes(o.challenge),
      rp: { id: o.rpId, name: "Forgeron Cloud" }, user: { id: bytes(o.user.id), name: o.user.name,
        displayName: o.user.displayName },
      pubKeyCredParams: o.algorithms.map((alg) => ({ type: "public-key", alg })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none", timeout: 120000 } });
    const r = await post("/passkey/create", { credential: { id: c.id, type: c.type,
      response: { clientDataJSON: b64(c.response.clientDataJSON),
        attestationObject: b64(c.response.attestationObject) } } });
    if (r.ok) location.assign(next); else fail("The account could not be created.");
  } catch { fail("No passkey was made."); }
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

const frame = (title: string, body: string, nonce: string, back = "/") =>
  page(title, body, { app: null, return: back }, nonce, SCRIPT);

/** Not signed in: a passkey, or a new account. `back` is where to go once in. */
export const welcomePage = (nonce: string, back: string): Rendered => ({
  status: 200,
  html: frame(
    "Forgeron Cloud",
    `<h1>Forgeron Cloud</h1>
<p>Your developer account. A passkey is all it takes: no password.</p>
<div class="actions"><button type="button" id="passkey-sign-in">Sign in with a passkey</button></div>
<p class="error" id="passkey-error" hidden></p>
<div class="or">or create an account</div>
<form id="account-create">
<label for="handle">Handle</label>
<input id="handle" name="handle" pattern="[a-z][a-z0-9\\-]{0,38}" maxlength="39" autocomplete="username" required>
<label for="name">Name</label>
<input id="name" name="name" maxlength="120" autocomplete="name" required>
<button class="quiet" type="submit">Create an account</button></form>`,
    nonce,
    back,
  ),
});

export const accountPage = (
  who: { handle: string; name: string; devices: { id: string; name: string }[] },
  nonce: string,
): Rendered => ({
  status: 200,
  html: frame(
    "Forgeron Cloud",
    `<h1>${escape(who.name)}</h1>
<p>@${escape(who.handle)} · ${who.devices.length === 0 ? "No device signed in yet: run <code>stackforge login</code>." : `${who.devices.length} device${who.devices.length === 1 ? "" : "s"}.`}</p>
${who.devices
  .map(
    (
      d,
    ) => `<form method="post" action="/devices/revoke"><input type="hidden" name="device" value="${escape(d.id)}">
<label>${escape(d.name)}</label><button class="quiet" type="submit">Sign this device out</button></form>`,
  )
  .join("\n")}
<form method="post" action="/sign-out"><button type="submit">Sign out</button></form>`,
    nonce,
  ),
});

/** The code `stackforge login` printed, typed here. */
export const deviceCodePage = (nonce: string, typed = "", error?: string): Rendered => ({
  status: error === undefined ? 200 : 400,
  html: frame(
    "Sign in a device",
    `<h1>Sign in a device</h1>
<p>Type the code your terminal shows.</p>
<form method="post" action="/device">
<label for="code">Code</label>
<input id="code" name="code" value="${escape(typed)}" autocomplete="off" autocapitalize="characters" maxlength="9" required autofocus>
${error === undefined ? "" : `<p class="error">${escape(error)}</p>`}
<button type="submit">Continue</button></form>`,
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
    `<h1>Sign in ${escape(request.name)}?</h1>
<p>Only if you ran <code>stackforge login</code> and it shows <strong>${escape(
      `${request.userCode.slice(0, 4)}-${request.userCode.slice(4)}`,
    )}</strong>. It will deploy and seal apps as you.</p>
<form method="post" action="/device/answer"><input type="hidden" name="code" value="${escape(request.userCode)}">
<button type="submit" name="answer" value="approve">Sign it in</button>
<button class="quiet" type="submit" name="answer" value="deny">Deny</button></form>`,
    nonce,
  ),
});

export const deviceDonePage = (approved: boolean, nonce: string): Rendered => ({
  status: 200,
  html: frame(
    approved ? "Device signed in" : "Device denied",
    approved
      ? `<h1>Device signed in</h1><p>Go back to your terminal: it goes on by itself.</p>`
      : `<h1>Denied</h1><p>The device was not signed in.</p>`,
    nonce,
  ),
});
