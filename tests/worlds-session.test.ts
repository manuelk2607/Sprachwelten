import {prepareLegacyProjectAccount} from '../lib/auth/project-accounts';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { SESSION_COOKIE, token } from "@worlds-hub/auth";
import { hash } from "@worlds-hub/auth/store";
import { createWorldsConfig, mappedLearningUser, worldsRoute } from "../lib/auth/worlds";
import { worldsProductionOrigin, worldsProductionVariables } from "../lib/worlds-production";

const origin = "https://sprach-pilot.test";
const issuer = "https://issuer.test/auth";
const env = {
  WORLDS_PILOT_ENABLED: "true",
  WORLDS_PILOT_ORIGIN: origin,
  WORLDS_PILOT_DATABASE_HOST: "ep-qa.neon.tech",
  DATABASE_URL: "postgres://ep-qa.neon.tech/sprachspiel",
  NEON_AUTH_BASE_URL: "https://ep-qa.neonauth.eu.neon.tech/sprachspiel/auth",
  WORLDS_CLIENT_ID: "test-client",
  WORLDS_ISSUER: issuer,
  WORLDS_RESOURCE: origin + "/api",
};

test("Worlds login requires an isolated Sprachwelten database and its own managed Auth endpoint", () => {
  const query = async () => [];
  assert.equal(createWorldsConfig({}, query), undefined);
  assert.equal(createWorldsConfig({...env, WORLDS_PILOT_ORIGIN: "https://sprachwelten.maki26.workers.dev"}, query), undefined);
  assert.equal(createWorldsConfig({...env, DATABASE_URL: "postgres://wrong.neon.tech/sprachspiel"}, query), undefined);
  assert.equal(createWorldsConfig({...env, NEON_AUTH_BASE_URL: "https://ep-other.neonauth.eu.neon.tech/sprachspiel/auth"}, query), undefined);
  assert.equal(createWorldsConfig(env, query)?.origin, origin);
});

test("production login requires the registered client, exact live database and separate native Auth endpoint", () => {
  const query = async () => [];
  const production = {
    ...worldsProductionVariables,
    DATABASE_URL: "postgres://ep-ancient-night-b9a3flsm-pooler.c-7.eu-central-1.aws.neon.tech/sprachspiel",
    NEON_AUTH_BASE_URL: "https://ep-ancient-night-b9a3flsm.neonauth.c-7.eu-central-1.aws.neon.tech/sprachspiel/auth",
  };
  assert.equal(createWorldsConfig(production, query)?.origin, worldsProductionOrigin);
  for (const mismatch of [
    { WORLDS_PRODUCTION_ENABLED: "false" },
    { WORLDS_CLIENT_ID: env.WORLDS_CLIENT_ID },
    { DATABASE_URL: env.DATABASE_URL },
    { NEON_AUTH_BASE_URL: env.NEON_AUTH_BASE_URL },
    { WORLDS_PILOT_ENABLED: "true" },
  ]) assert.equal(createWorldsConfig({ ...production, ...mismatch }, query), undefined);
});

test("Worlds resolves only an explicitly mapped local learner and revokes access on local ban or logout", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE SCHEMA neon_auth;
      CREATE TABLE neon_auth."user" (id uuid PRIMARY KEY, name text NOT NULL, banned boolean, "banExpires" timestamptz);
      CREATE TABLE vocabulary_notebooks (id text PRIMARY KEY, owner_id text NOT NULL);
    `);
    const migration = await readFile(new URL("../db/migrations/027_worlds_identity.sql", import.meta.url), "utf8");
    await db.exec(migration);
    await db.exec(await readFile(new URL("../db/migrations/028_worlds_project_accounts.sql",import.meta.url),"utf8"));
    const query = async (text: string, values: unknown[]) => (await db.query<Record<string, unknown>>(text, values)).rows;
    const config = createWorldsConfig(env, query)!;
    const id = crypto.randomUUID(), subject = token(), csrf = token(), raw = token(), sessionKey = await hash(raw);
    await query('INSERT INTO neon_auth."user" (id,name) VALUES ($1,$2)', [id, "Existing learner"]);
    await prepareLegacyProjectAccount(id,query);
    await query("INSERT INTO vocabulary_notebooks VALUES ('old-private-notebook',$1)", [id]);
    await config.store.putSession(sessionKey, {issuer, sub:subject, expires:Date.now()+60_000, csrf, email:"example@example.test"});
    const cookie = SESSION_COOKIE + "=" + raw;
    const request = new Request(origin + "/auth/status", {headers: {cookie}});
    assert.deepEqual(await (await worldsRoute(request, config, query)).json(), {user:null});
    await query("INSERT INTO worlds_identity_links (issuer,subject,local_user_id) VALUES ($1,$2,$3)", ["https://wrong-issuer.test", subject, id]);
    assert.equal(await mappedLearningUser(request, config, query), undefined);
    await query("UPDATE worlds_identity_links SET issuer=$1 WHERE local_user_id=$2", [issuer, id]);
    const learner = await mappedLearningUser(request, config, query);
    assert.deepEqual(learner, {id, name:"Existing learner"});
    const otherLogin = new Request(origin + "/auth/status", {headers: {cookie: cookie + "; __Secure-neon-auth.session_token=fixture"}});
    assert.deepEqual(await (await worldsRoute(otherLogin, config, query)).json(), {user:learner});
    assert.deepEqual(await query("SELECT id FROM vocabulary_notebooks WHERE owner_id=$1", [learner!.id]), [{id:"old-private-notebook"}]);
    assert.equal(await mappedLearningUser(new Request("https://other-pilot.test/auth/status", {headers: {cookie}}), config, query), undefined);
    await query('UPDATE neon_auth."user" SET banned=true WHERE id=$1', [id]);
    assert.equal(await mappedLearningUser(request, config, query), undefined);
    await query('UPDATE neon_auth."user" SET "banExpires"=now()-interval \'1 minute\' WHERE id=$1', [id]);
    assert.equal((await mappedLearningUser(request, config, query))?.id, id);

    const logout = (csrf: string) => worldsRoute(new Request(origin+"/auth/logout?locale=en", {method:"POST", headers: {cookie, origin},
      body: new URLSearchParams({csrf})}), config, query);
    assert.equal((await logout(token())).status, 403);
    assert.equal((await mappedLearningUser(request, config, query))?.id, id);
    assert.equal((await logout(csrf)).headers.get("location"), "/en/learn");
    assert.equal(await mappedLearningUser(request, config, query), undefined);
  } finally { await db.close(); }
});

test('the central sign-in link starts a top-level PKCE navigation and stores only approved destinations',async t=>{
  const destinations:string[]=[];
  const config=createWorldsConfig(env,async(sql:string,params:unknown[])=>{
    if(sql.startsWith('INSERT INTO public.worlds_auth_transactions'))destinations.push(JSON.parse(String(params[1])).next);
    return [];
  })!;
  let requests=0;
  t.mock.method(globalThis,'fetch',async()=>{requests++;return Response.json({issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',jwks_uri:issuer+'/jwks',response_types_supported:['code'],subject_types_supported:['public'],id_token_signing_alg_values_supported:['EdDSA'],code_challenge_methods_supported:['S256']});});
  assert.equal((await worldsRoute(new Request(origin+'/auth/start'),config,async()=>[])).status,403);
  assert.equal(requests,0);assert.equal(destinations.length,0);
  const start=(next:string)=>worldsRoute(new Request(origin+'/auth/start?'+new URLSearchParams({ui_locales:'en',next}),{headers:{'sec-fetch-mode':'navigate','sec-fetch-dest':'document'}}),config,async()=>[],false);
  const response=await start('/auth/worlds-en');
  assert.equal(response.status,303);const target=new URL(response.headers.get('location')!);
  assert.equal(target.searchParams.get('redirect_uri'),origin+'/auth/callback');assert.equal(target.searchParams.get('code_challenge_method'),'S256');assert.equal(target.searchParams.get('ui_locales'),'en');
  assert.match(response.headers.get('set-cookie')!,/HttpOnly; Secure; SameSite=Lax/);assert.doesNotMatch(response.headers.get('set-cookie')!,/Domain=/);
  const room=await start('/room/AB12CD');
  assert.equal(room.status,303);assert.doesNotMatch(room.headers.get('location')!,/AB12CD|[?&]next=/);
  await start('/me?area=learn');await start('/room/AB12CD?next=//foreign.test');
  assert.deepEqual(destinations,['/auth/worlds-en','/room/AB12CD','/me?area=learn','/auth/worlds']);
  const retry=await worldsRoute(new Request(origin+'/auth/worlds-en?next=%2Froom%2FAB12CD'),config,async()=>[],false);
  assert.match(await retry.text(),/href="\/auth\/start\?next=%2Froom%2FAB12CD&amp;ui_locales=en"/);
});

test('incomplete callbacks offer a localized restart without reflecting callback data', async t => {
  const query = async () => { throw new Error('Unexpected database access'); };
  const config = createWorldsConfig(env, query)!;
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected provider request'); });
  const callback = (queryString: string) => worldsRoute(new Request(origin + '/auth/callback?' + queryString), config, query);
  for (const [locale, message, retryPath] of [
    ['de', 'Die Anmeldung ist unvollständig. Starte sie bitte erneut.', '/auth/worlds?next=%2Flernen'],
    ['en', 'The sign-in is incomplete. Please start again.', '/auth/worlds-en?next=%2Fen%2Flearn'],
  ] as const) {
    for (const queryString of ['', 'code=private-callback-value', 'state=first&state=second&code=private-callback-value',
      'state=state&code=private-callback-value&error=access_denied', 'state=state&code=']) {
      const response = await callback(queryString + '&ui_locales=' + locale + '&next=https://foreign.test');
      assert.equal(response.status, 400);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.match(response.headers.get('x-robots-tag')!, /noindex/);
      assert.equal(response.headers.get('set-cookie'), null);
      const html = await response.text();
      assert.ok(html.includes(`<html lang="${locale}">`));
      assert.ok(html.includes(message));
      assert.ok(html.includes(`href="${retryPath}"`));
      assert.doesNotMatch(html, /private-callback-value|foreign\.test/);
    }
  }
  await assert.rejects(callback('state=state&code=code'), /Missing transaction/);
  await assert.rejects(callback('state=state&error=access_denied'), /Missing transaction/);
});
