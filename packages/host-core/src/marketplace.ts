/**
 * The Marketplace ops (`admin.marketplace.*`) of an Organization, shared by Forgeron Cloud and the
 * in-memory Organization of the tests: what Forgeron's apps are, what each asks for, who asked
 * for it, and the install by an admin. Listing and asking are open to any person of the
 * Organization; installing and dropping requests need `marketplace.write`, which the platform
 * checks before this runs.
 */

/** A Forgeron app an Organization can install, as the Marketplace lists it. */
export interface MarketplaceApp {
  app_id: string;
  name: string;
  summary: string;
  version: string;
  publisher: string;
  permissions: { permission: string; level: string | null; why: string | null }[];
}

export interface MarketplaceRequest {
  app_id: string;
  person: string;
  note: string;
  requested_at: string;
}

/** What the ops need of an Organization. */
export interface MarketplaceStore {
  catalog(): Promise<MarketplaceApp[]> | MarketplaceApp[];
  /** The manifest ids of the apps installed here. */
  installed(): string[];
  requests(): MarketplaceRequest[];
  addRequest(request: MarketplaceRequest): void;
  clearRequests(app: string): void;
  install(
    app: string,
    by: string,
  ): Promise<{ ok: true; version: string } | { ok: false; message: string }>;
  now(): string;
}

export type MarketplaceReply =
  | { ok: true; value: unknown }
  | { ok: false; kind: "precondition_failed" | "unknown_op"; message: string };

const refuse = (message: string): MarketplaceReply => ({
  ok: false,
  kind: "precondition_failed",
  message,
});

/** Whether an op is one of the Marketplace. */
export const isMarketplaceOp = (op: string): boolean => op.startsWith("admin.marketplace.");

/** Whether any person of the Organization may call it (the others need `marketplace.write`). */
export const isOpenMarketplaceOp = (op: string): boolean =>
  op === "admin.marketplace.list" || op === "admin.marketplace.request";

export async function marketplaceOp(
  store: MarketplaceStore,
  op: string,
  args: Record<string, unknown>,
  by: string,
  admin: boolean,
): Promise<MarketplaceReply> {
  const catalog = await store.catalog();
  const known = (app: unknown) => catalog.find((a) => a.app_id === app);
  switch (op) {
    case "admin.marketplace.list": {
      const installed = new Set(store.installed());
      const all = store.requests();
      const mine = all.filter((r) => r.person === by);
      const shown = admin ? all : mine;
      return {
        ok: true,
        value: {
          apps: catalog.map((a) => ({
            ...a,
            installed: installed.has(a.app_id),
            requested: mine.some((r) => r.app_id === a.app_id),
            requests: shown.filter((r) => r.app_id === a.app_id).length,
          })),
          requests: shown,
        },
      };
    }
    case "admin.marketplace.request": {
      const app = known(args.app_id);
      if (app === undefined) return refuse(`The Marketplace has no app ${String(args.app_id)}.`);
      if (store.installed().includes(app.app_id))
        return refuse(`${app.name} is already installed.`);
      if (store.requests().some((r) => r.app_id === app.app_id && r.person === by))
        return refuse(`You already asked for ${app.name}.`);
      store.addRequest({
        app_id: app.app_id,
        person: by,
        note: String(args.note ?? ""),
        requested_at: store.now(),
      });
      return { ok: true, value: {} };
    }
    case "admin.marketplace.install": {
      const app = known(args.app_id);
      if (app === undefined) return refuse(`The Marketplace has no app ${String(args.app_id)}.`);
      if (store.installed().includes(app.app_id))
        return refuse(`${app.name} is already installed.`);
      const done = await store.install(app.app_id, by);
      if (!done.ok) return refuse(done.message);
      store.clearRequests(app.app_id);
      return { ok: true, value: { version: done.version } };
    }
    case "admin.marketplace.dismiss":
      if (known(args.app_id) === undefined)
        return refuse(`The Marketplace has no app ${String(args.app_id)}.`);
      store.clearRequests(String(args.app_id));
      return { ok: true, value: {} };
    default:
      return { ok: false, kind: "unknown_op", message: "Not a Marketplace op." };
  }
}
