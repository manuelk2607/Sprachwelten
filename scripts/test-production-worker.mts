import "./sites-env.mts";
import assert from "node:assert/strict";
import { unstable_startWorker } from "wrangler";
import {
  worldsProductionAuthUrl,
  worldsProductionDatabaseHost,
  worldsProductionOrigin,
} from "../lib/worlds-production.ts";

const config = process.argv[2];
assert.ok(config, "A generated production Worker configuration is required.");

// Match the production URL checks with synthetic credentials. The selected
// routes complete without database or identity-provider requests.
const worker = await unstable_startWorker({
  config,
  build: { bundle: false },
  bindings: {
    AI: { type: "plain_text", value: "disabled-for-release-route-check" },
    DATABASE_URL: {
      type: "plain_text",
      value: `postgres://release-fixture:release-fixture@${worldsProductionDatabaseHost}/sprachspiel`,
    },
    NEON_AUTH_BASE_URL: { type: "plain_text", value: worldsProductionAuthUrl },
    NEON_AUTH_COOKIE_SECRET: { type: "plain_text", value: "synthetic-release-cookie-key-only-32-characters" },
  },
  dev: {
    remote: false,
    persist: false,
    watch: false,
    origin: { hostname: new URL(worldsProductionOrigin).hostname, secure: true },
    server: { hostname: "127.0.0.1", port: 0 },
    inspector: { port: 0 },
    logLevel: "warn",
  },
});

async function check(
  path: string,
  expectedStatus: number,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) {
  const response = await worker.fetch(worldsProductionOrigin + path, {
    redirect: "manual",
    signal: AbortSignal.timeout(8_000),
    ...init,
  }).catch((cause) => {
    throw new Error(`Could not check ${path} in the built production Worker. Build a fresh package and retry.`, { cause });
  });
  assert.equal(response.status, expectedStatus, `${path} in the built production Worker`);
  return response;
}

try {
  await worker.ready;
  for (const [locale, path] of [["de", "/lernen"], ["en", "/en/learn"]]) {
    assert.match(await (await check(path, 200)).text(), new RegExp(`<html[^>]+lang="${locale}"`));
  }
  const status = await check("/auth/status", 405, { method: "POST" });
  assert.equal(status.headers.get("cache-control"), "no-store");
  await check("/auth/worlds/profile", 405);
  const localSignIn = await check("/api/auth/sign-in/email", 403, {
    method: "POST",
    headers: { origin: worldsProductionOrigin, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal((await localSignIn.json() as { code?: string }).code, "WORLDS_SIGN_IN_REQUIRED");
  assert.deepEqual(localSignIn.headers.getSetCookie(), []);
  const nativeSession = await check("/api/auth/get-session", 403);
  assert.equal((await nativeSession.json() as { code?: string }).code, "WORLDS_SIGN_IN_REQUIRED");
  assert.equal(nativeSession.headers.get("cache-control"), "no-store");
  assert.deepEqual(nativeSession.headers.getSetCookie(), []);
  console.log("Built production Worker passed DE/EN learning routes, Worlds routing and the native login gate.");
} finally {
  await worker.dispose();
}
