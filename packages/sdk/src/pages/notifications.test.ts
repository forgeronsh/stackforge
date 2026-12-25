import { describe, expect, it, vi } from "vitest";

import {
  groupNotifications,
  loadNotifications,
  markNotificationsRead,
  shortTime,
  type AppNotification,
} from "./notifications.ts";
import { sharedDomain, themeOf } from "./theme.ts";

const one = (id: number, part: Partial<AppNotification> = {}): AppNotification => ({
  id,
  title: `N${id}`,
  body: null,
  created: id,
  read: false,
  app: "helpdesk",
  appName: "Helpdesk",
  icon: null,
  url: "https://helpdesk.acme.example/t/1",
  ...part,
});

describe("notifications", () => {
  it("makes one row of what leads to the same page, and keeps the read ones apart", () => {
    const rows = groupNotifications([
      one(5),
      one(4, { url: "https://helpdesk.acme.example/t/2" }),
      one(3),
      one(2, { read: true }),
    ]);
    expect(rows.map((r) => r.ids)).toEqual([[5, 3], [4], [2]]);
    expect(rows[0]?.latest.title).toBe("N5");
  });

  it("says when in few words", () => {
    const now = new Date(2026, 11, 23, 15, 0).getTime() / 1000;
    expect(shortTime(now - 20, now)).toBe("now");
    expect(shortTime(now - 250, now)).toBe("4 min");
    expect(shortTime(now - 3 * 3600, now)).toBe("3 h");
    expect(shortTime(now - 24 * 3600, now)).toBe("Tuesday");
    expect(shortTime(now - 11 * 86_400, now)).toBe("12 Dec");
  });

  it("reads a page and marks them read with the header a foreign page cannot send", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      Response.json(
        String(url).endsWith("read") ? { ok: true } : { unread: 1, notifications: [one(9)] },
      ),
    );
    const inbox = await loadNotifications(50, fetcher);
    expect(fetcher.mock.calls[0]?.[0]).toBe("/_sf/notifications?before=50");
    expect(inbox).toEqual({ unread: 1, notifications: [one(9)], next: null });
    await markNotificationsRead([9, 7], fetcher);
    expect(fetcher.mock.calls.slice(1).map((c) => c[0])).toEqual([
      "/_sf/notifications/9/read",
      "/_sf/notifications/7/read",
    ]);
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      keepalive: true,
      headers: { "x-stackforge-request": "1" },
    });
  });

  it("fails when the front door does", async () => {
    const down: typeof fetch = async () => new Response("no", { status: 500 });
    await expect(loadNotifications(undefined, down)).rejects.toThrow("did not come");
    await expect(markNotificationsRead("all", down)).rejects.toThrow("could not be marked");
  });
});

describe("the theme", () => {
  it("is shared by the addresses under the same one", () => {
    expect(sharedDomain("tasks.acme.example")).toBe("acme.example");
    expect(sharedDomain("tasks-acme.forgeron.test")).toBe("forgeron.test");
    expect(sharedDomain("localhost")).toBeNull();
    expect(sharedDomain("127.0.0.1")).toBeNull();
  });

  it("reads only the two it knows", () => {
    expect(themeOf("a=1; sf_theme=dark")).toBe("dark");
    expect(themeOf("sf_theme=blue")).toBeNull();
    expect(themeOf("")).toBeNull();
  });
});
