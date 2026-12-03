import assert from "node:assert/strict";
import { test } from "node:test";
import { worldsProductionOrigin } from "../lib/worlds-production.ts";
import { assertWorldsCutoverReady } from "../scripts/check-worlds-cutover.mts";

const previousRelease: typeof fetch = async (input, init) => {
  assert.equal(input, `${worldsProductionOrigin}/api/auth/get-session`);
  assert.equal(init?.cache, "no-store");
  return Response.json(null);
};

test("the first Worlds-only upload waits for active legacy sessions or grants", async () => {
  await assertWorldsCutoverReady(async () => [{ active_unlinked_sessions: 0, retained_grants: 0 }], previousRelease);
  for (const [active, retained] of [[1, 0], [0, 1]]) {
    await assert.rejects(assertWorldsCutoverReady(async () => [{
      active_unlinked_sessions: active,
      retained_grants: retained,
    }], previousRelease), /cutover paused/);
  }
});

test("later releases keep migration proof sessions and skip the cutover query", async () => {
  await assertWorldsCutoverReady(
    async () => assert.fail("An unchanged sign-in mode must not check migration sessions"),
    async () => Response.json({ code: "WORLDS_SIGN_IN_REQUIRED" }, { status: 403 }),
  );
});

test("the cutover requires a recognized deployed mode and known session counts", async () => {
  await assert.rejects(assertWorldsCutoverReady(
    async () => assert.fail("An unknown release must stop before querying the database"),
    async () => Response.json({ code: "OTHER" }, { status: 403 }),
  ), /deployed Sprachwelten sign-in mode/);
  await assert.rejects(assertWorldsCutoverReady(async () => [], previousRelease), /legacy session counts/);
});
