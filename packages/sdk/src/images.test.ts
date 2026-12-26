import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";
import { z } from "zod";

import { action, app } from "./index.ts";
import { testApp } from "./testing.ts";

const shop = app({
  id: "moreau.shop",
  name: "Shop",
  modules: ["photos"],
  resources: { blob: { maxSize: "5MB", types: ["image/*"] } },
});
const cover = action(
  {
    name: "photos.cover",
    description: "Makes the cover of a photo.",
    access: "write",
    input: z.object({ key: z.string() }),
  },
  async ({ key }, { images }) => {
    const { width, height, contentType } = await images.resize(key, {
      ...{ save: `covers/${key}`, width: 64, height: 32, fit: "cover" },
      metadata: { from: key },
    });
    return { width, height, contentType };
  },
);
const keep = action(
  {
    name: "photos.keep",
    description: "Keeps a photo.",
    access: "write",
    input: z.object({ key: z.string(), file: z.string() }),
  },
  async ({ key, file }, { files }) => {
    const url = new URL(`../../../fixtures/image/${file}`, import.meta.url).href;
    await files.put(key, readFileSync(fileURLToPath(url)), { contentType: "image/jpeg" });
  },
);
const kept = action(
  { name: "photos.kept", description: "Lists them.", access: "read", input: z.object({}) },
  async (_input, { files }) => files.list(),
);

it("makes a picture smaller beside the one it comes from, and says what is not one", async () => {
  const t = testApp({ app: shop, definitions: [cover, keep, kept] });
  await t.run(keep, { key: "a.jpg", file: "phone.jpg" });
  expect(await t.run(cover, { key: "a.jpg" })).toEqual({
    ...{ width: 64, height: 32, contentType: "image/jpeg" },
  });
  expect(await t.run(kept, {})).toEqual(["a.jpg", "covers/a.jpg"]);
  await t.run(keep, { key: "b.jpg", file: "text.jpg" });
  await expect(t.run(cover, { key: "b.jpg" })).rejects.toThrow("not a JPEG, PNG or WebP");
  await expect(t.run(cover, { key: "none.jpg" })).rejects.toThrow("does not exist");
});
