/**
 * What runs in the browser for the pushes, the same at every Organization's address, on Forgeron
 * Cloud and on a server that hosts itself: the service worker that shows them, and the script of
 * the page where a person adds a browser. The server takes its copies from here
 * (`crates/sf-serve/src/push-*.js`, written by this package's tests with `vitest run -u`).
 */

export const PUSH_PATH = "/_sf/push";
export const PUSH_WORKER_PATH = `${PUSH_PATH}/sw.js`;
export const PUSH_MANIFEST_PATH = `${PUSH_PATH}/app.webmanifest`;
export const PUSH_DEVICES_PATH = `${PUSH_PATH}/devices`;

/** Shows a push, and opens what it is about. Safari reads the same message by itself. */
export const PUSH_WORKER = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("push", (event) => {
  const { title, body, tag, navigate } = event.data.json().notification;
  event.waitUntil(self.registration.showNotification(title, {
    body, tag, renotify: tag !== undefined, icon: "/_sf/org-icon", data: navigate }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.data));
});
self.addEventListener("pushsubscriptionchange", (event) => event.waitUntil((async () => {
  const options = event.oldSubscription?.options;
  const next = event.newSubscription ?? (options && await self.registration.pushManager.subscribe(options));
  if (!next) return;
  const { endpoint, keys } = next.toJSON();
  await fetch("${PUSH_DEVICES_PATH}", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpoint, ...keys }) });
})()));
`;

/** The script of that page. Its parts (`data-part`) and ids are those both runtimes draw. */
export const PUSH_SCRIPT = `
const about = JSON.parse(document.getElementById("push").textContent);
const show = (id) => {
  for (const part of document.querySelectorAll("[data-part]")) part.hidden = part.dataset.part !== id;
};
const fail = (text) => {
  const error = document.getElementById("push-error");
  const body = document.createElement("p");
  body.className = "fg-alert-body";
  body.textContent = text;
  error.className = "fg-alert fg-c-red";
  error.replaceChildren(body);
  error.hidden = false;
};
const key = Uint8Array.from(atob(about.key.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const same = (subscription) => {
  const had = new Uint8Array(subscription.options.applicationServerKey ?? []);
  return had.length === key.length && had.every((byte, i) => byte === key[i]);
};
const worker = () => navigator.serviceWorker.register("${PUSH_WORKER_PATH}", { scope: "${PUSH_PATH}/" });
const ready = async (registration) => {
  const started = registration.installing ?? registration.waiting;
  if (registration.active || !started) return;
  await new Promise((done) => started.addEventListener("statechange", () => {
    if (started.state === "activated") done();
  }));
};
const add = async () => {
  const registration = await worker();
  await ready(registration);
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !same(subscription)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys } = subscription.toJSON();
  const r = await fetch("${PUSH_DEVICES_PATH}", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpoint, ...keys }) });
  if (!r.ok) throw new Error("not kept");
  const { id } = await r.json();
  const link = document.getElementById("push-back");
  if (link) link.hash = "sf-device=" + id;
  show("on");
};
const able = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
if (!able) show(/iPhone|iPad|Macintosh.*Mobile/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 ? "home" : "none");
else if (Notification.permission === "denied") show("denied");
else {
  show("ask");
  if (Notification.permission === "granted") add().catch(() => {});
}
document.getElementById("push-add").addEventListener("click", async () => {
  const answer = await Notification.requestPermission();
  if (answer === "denied") return show("denied");
  if (answer !== "granted") return;
  try { await add(); } catch { fail("This browser could not be added. Try again."); }
});
`;
