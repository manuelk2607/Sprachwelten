import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionRevocationPath } from "@worlds-hub/auth/session-revocation";
import { worldsProductionOrigin, worldsProductionVariables } from "../lib/worlds-production";
import { checkLiveRelease } from "../scripts/check-live-release.mts";

function fixture({ missingLearning = 0, allowNative = false, previousRelease = false } = {}) {
  const paths: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, worldsProductionOrigin);
    assert.equal(init?.redirect, "manual");
    paths.push(url.pathname);
    const privateHeaders = { "cache-control": "no-store" };
    switch (url.pathname) {
      case "/lernen":
        if (missingLearning-- > 0) return new Response(null, { status: 404 });
        return new Response('<html lang="de">');
      case "/en/learn":
        return new Response('<html lang="en">');
      case "/auth/worlds":
      case "/auth/worlds-en":
        return new Response();
      case "/auth/login": {
        assert.equal(init?.method, "POST");
        const target = new URL(worldsProductionVariables.WORLDS_ISSUER + "/oauth2/authorize");
        target.search = new URLSearchParams({
          redirect_uri: worldsProductionOrigin + "/auth/callback",
          code_challenge_method: "S256",
          ui_locales: url.searchParams.get("ui_locales")!,
        }).toString();
        return new Response(null, { status: 303, headers: { ...privateHeaders, location: target.href } });
      }
      case "/auth/status":
        return Response.json({ user: null, source: "anonymous" }, { headers: privateHeaders });
      case sessionRevocationPath:
        assert.equal(init?.method, "POST");
        return Response.json({ err: "invalid_request" }, { status: 400 });
      case "/api/auth/sign-in/email":
        return Response.json({ code: allowNative ? "INVALID_BODY" : "WORLDS_SIGN_IN_REQUIRED" }, { status: allowNative ? 400 : 403 });
      case "/api/auth/get-session":
        if (previousRelease) return Response.json(null, { headers: privateHeaders });
        return Response.json({ code: "WORLDS_SIGN_IN_REQUIRED" }, { status: 403, headers: privateHeaders });
      default:
        assert.fail(`Unexpected release check: ${url.pathname}`);
    }
  };
  return { request, paths };
}

test("the live release retries missing routes without repeating successful checks", async () => {
  const { request, paths } = fixture({ missingLearning: 1 });
  await checkLiveRelease({ request, retryDelay: 0 });
  assert.equal(paths.filter(path => path === "/lernen").length, 2);
  assert.equal(paths.filter(path => path === "/en/learn").length, 1);
  assert.equal(paths.filter(path => path === sessionRevocationPath).length, 1);
  assert.equal(paths.filter(path => path === "/auth/login").length, 2);
});

test("the live release rejects missing learning and an open native sign-in", async () => {
  const { request } = fixture({ missingLearning: 3, allowNative: true });
  await assert.rejects(checkLiveRelease({ request, retryDelay: 0 }), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 2);
    assert.match(error.errors[0].message, /\/lernen/);
    assert.match(error.errors[1].message, /\/api\/auth\/sign-in\/email/);
    assert.deepEqual(error.errors.map(({ actual, expected }) => [actual, expected]), [[404, 200], [400, 403]]);
    return true;
  });
});

test("the live release detects the previous worker even when every public route works", async () => {
  const { request } = fixture({ previousRelease: true });
  await checkLiveRelease({ request, baseline: true, attempts: 1 });
  await assert.rejects(checkLiveRelease({ request, attempts: 1 }), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 1);
    assert.match(error.errors[0].message, /\/api\/auth\/get-session/);
    assert.equal(error.errors[0].actual, 200);
    assert.equal(error.errors[0].expected, 403);
    return true;
  });
});
