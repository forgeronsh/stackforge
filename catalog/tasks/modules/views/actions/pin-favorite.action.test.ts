import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listFavorites } from "../queries/list-favorites.query.ts";
import { pinFavorite } from "./pin-favorite.action.ts";

test("favorites keep the order the person sets, once each", async () => {
  const app = mount();
  await app.run(pinFavorite, { kind: "view", targetId: "vw_1" });
  await app.run(pinFavorite, { kind: "issue", targetId: "is_1" });
  await app.run(pinFavorite, { kind: "project", targetId: "pj_1", afterId: null });
  const order = async () => (await app.run(listFavorites, {})).map((f) => f.targetId);
  expect(await order()).toEqual(["pj_1", "vw_1", "is_1"]);
  await app.run(pinFavorite, { kind: "issue", targetId: "is_1", afterId: "p_ada:project:pj_1" });
  expect(await order()).toEqual(["pj_1", "is_1", "vw_1"]);
  await app.run(pinFavorite, { kind: "view", targetId: "vw_1", pinned: false });
  expect(await order()).toEqual(["pj_1", "is_1"]);
  expect(await app.as({ profile: "member", id: "p_bob" }).run(listFavorites, {})).toEqual([]);
});
