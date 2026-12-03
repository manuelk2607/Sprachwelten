import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { sessionEventContentType, sessionRevocationPath } from "@worlds-hub/auth/session-revocation";
import { worldsProductionOrigin, worldsProductionVariables } from "../lib/worlds-production.ts";

const origin = worldsProductionOrigin;

export async function checkLiveRelease(
  { baseline = false, attempts = 3, retryDelay = 2_000, request = fetch }: {
    baseline?: boolean;
    attempts?: number;
    retryDelay?: number;
    request?: typeof fetch;
  } = {},
) {
  async function check(path: string, expected: number, init?: RequestInit) {
    const response = await request(origin + path, {
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
      ...init,
    });
    assert.equal(response.status, expected, path);
    return response;
  }

  async function localizedRoutes(locale: string, path: string, account: string) {
    const page = await check(path, 200);
    assert.match((await page.text()).match(/<html[^>]+>/)?.[0] ?? "", new RegExp(`lang="${locale}"`), path);
    await (await check(account, 200)).body?.cancel();
    const params = new URLSearchParams({ next: path, ui_locales: locale });
    const auth = await check(`/auth/login?${params}`, 303, { method: "POST", headers: { origin } });
    const target = new URL(auth.headers.get("location")!);
    assert.equal(target.origin, new URL(worldsProductionVariables.WORLDS_ISSUER).origin);
    assert.equal(target.searchParams.get("redirect_uri"), origin + "/auth/callback");
    assert.equal(target.searchParams.get("code_challenge_method"), "S256");
    assert.equal(target.searchParams.get("ui_locales"), locale);
    assert.equal(auth.headers.get("cache-control"), "no-store");
  }

  async function accountRoutes() {
    const status = await check("/auth/status", 200);
    const session = await status.json() as { user?: unknown; source?: string };
    assert.ok(session?.user === null && session.source === "anonymous", "Unexpected anonymous session response");
    assert.equal(status.headers.get("cache-control"), "no-store");
    const event = await check(sessionRevocationPath, 400, {
      method: "POST",
      headers: { "content-type": sessionEventContentType },
      body: "unsigned-release-readiness-check",
    });
    assert.ok((await event.json() as { err?: string }).err === "invalid_request", "Logout receiver rejected the request for the wrong reason");
    if (baseline) return;
    const native = await check("/api/auth/sign-in/email", 403, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: "{}",
    });
    assert.ok((await native.json() as { code?: string }).code === "WORLDS_SIGN_IN_REQUIRED", "Direct native login is still available");
    assert.equal(native.headers.getSetCookie().length, 0, "Direct native login issued a session cookie");
    const nativeSession = await check("/api/auth/get-session", 403);
    assert.equal((await nativeSession.json() as { code?: string }).code, "WORLDS_SIGN_IN_REQUIRED");
    assert.equal(nativeSession.headers.get("cache-control"), "no-store");
    assert.deepEqual(nativeSession.headers.getSetCookie(), []);
  }

  let pending = [
    () => localizedRoutes("de", "/lernen", "/auth/worlds"),
    () => localizedRoutes("en", "/en/learn", "/auth/worlds-en"),
    accountRoutes,
  ];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const checks = await Promise.allSettled(pending.map(run => run()));
    const failures = checks.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (failures.length === 0) return;
    if (attempt === attempts) throw new AggregateError(failures, "Sprachwelten live release checks failed.");
    pending = pending.filter((_, index) => checks[index].status === "rejected");
    await delay(retryDelay);
  }
}
