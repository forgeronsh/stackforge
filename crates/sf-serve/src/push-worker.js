self.addEventListener("install", () => self.skipWaiting());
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
  await fetch("/_sf/push/devices", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpoint, ...keys }) });
})()));
