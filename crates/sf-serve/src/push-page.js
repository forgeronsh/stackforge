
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
const worker = () => navigator.serviceWorker.register("/_sf/push/sw.js", { scope: "/_sf/push/" });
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
  const r = await fetch("/_sf/push/devices", { method: "POST", headers: { "content-type": "application/json" },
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
