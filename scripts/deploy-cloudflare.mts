import "./sites-env.mts";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { neon } from "@neondatabase/serverless";
import { readLimitBindings } from "../lib/read-guard.ts";
import { isWorldsProductionTarget, worldsProductionVariables } from "../lib/worlds-production.ts";
import { assertWorldsCutoverReady } from "./check-worlds-cutover.mts";
import { checkLiveRelease } from "./check-live-release.mts";

const dryRun = process.argv.includes("--dry-run");
const accountId = "ec3c070d8e4f88d2fc533d7d797f2daa";
if (!dryRun) {
  if (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_ACCOUNT_ID !== accountId) {
    throw new Error("Use the Cloudflare account that owns the production Sprachwelten Worker.");
  }
  if (!isWorldsProductionTarget({ ...process.env, ...worldsProductionVariables })) {
    throw new Error("Worlds requires the exact Sprachwelten production database and its native Auth endpoint.");
  }
}
const productionSql = dryRun ? null : neon(process.env.DATABASE_URL!);
if (productionSql) {
  const [ready] = await productionSql`SELECT
    to_regclass('public.worlds_auth_sessions') IS NOT NULL
    AND to_regclass('public.worlds_project_accounts') IS NOT NULL
    AND to_regclass('public.worlds_legacy_sessions') IS NOT NULL
    AND to_regclass('public.worlds_link_audit_pending_receipt') IS NOT NULL AS enabled`;
  if (ready?.enabled !== true) throw new Error("Run the tracked Sprachwelten migrations before enabling Worlds.");
}

const root = process.cwd();
const directory = path.join(root, "dist/server");
const config = JSON.parse(
  readFileSync(path.join(directory, "wrangler.json"), "utf8"),
);
// Generated build config is reused, with direct public routing in the owner's account.
config.name = "sprachwelten";
config.account_id = accountId;
config.workers_dev = true;
config.preview_urls = false;
config.triggers = { crons: ["17 3 * * *"] };
config.ratelimits = readLimitBindings;
config.ai = { binding: "AI" };
config.vars = { ...config.vars, ...worldsProductionVariables };
if(process.env.GOOGLE_SITE_VERIFICATION?.trim())config.vars={...config.vars,GOOGLE_SITE_VERIFICATION:process.env.GOOGLE_SITE_VERIFICATION.trim()};
config.r2_buckets = [
  ...(config.r2_buckets ?? []).filter(
    (bucket: { binding: string }) => bucket.binding !== "AUDIO",
  ),
  { binding: "AUDIO", bucket_name: "sprachwelten-audio" },
];
delete config.topLevelName;
delete config.routes;
delete config.route;
delete config.dispatch_namespaces;
const configPath = path.join(directory, "wrangler.direct.json");
writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
const preflight = spawnSync(process.execPath, ["scripts/test-production-worker.mts", configPath], {
  cwd: root,
  stdio: "inherit",
  timeout: 45_000,
  env: {
    ...process.env,
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
    CLOUDFLARE_INCLUDE_PROCESS_ENV: "false",
  },
});
if (preflight.error && "code" in preflight.error && preflight.error.code === "ETIMEDOUT") {
  throw new Error("Sprachwelten Worker route checks timed out. Move dist aside, run npm run build, then retry.", { cause: preflight.error });
}
if (preflight.error) throw preflight.error;
if (preflight.status !== 0) throw new Error("Sprachwelten Worker route checks failed before upload.");

// Local route checks use no provider session. Bind the real service only in the upload configuration.
config.services = [...(config.services ?? []), {binding: "WORLDS_LOCALE", service: "worlds-hub", entrypoint: "WorldsLocale"}];
writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");

const wrangler = "node_modules/wrangler/bin/wrangler.js";
let previousVersion: string | undefined;
if (productionSql) {
  const history = spawnSync(process.execPath, [wrangler, "deployments", "list", "--config", configPath, "--json"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 30_000,
  });
  if (history.error) throw history.error;
  if (history.status !== 0) throw new Error("Could not record the current Sprachwelten deployment before upload.");
  const deployments = JSON.parse(history.stdout) as {
    created_on: string;
    versions: { percentage: number; version_id: string }[];
  }[];
  const latest = deployments.sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on))[0];
  previousVersion = latest?.versions.length === 1 && latest.versions[0].percentage === 100
    ? latest.versions[0].version_id : undefined;
  console.log("Previous Sprachwelten deployment:", latest?.versions ?? []);
  await assertWorldsCutoverReady(statement => productionSql.query(statement));
}

const result = spawnSync(process.execPath, [
  wrangler,
  "deploy",
  "--config",
  configPath,
  "--keep-vars",
  ...(dryRun ? ["--dry-run"] : []),
], { cwd: root, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
if (!dryRun && result.status === 0) {
  try {
    await checkLiveRelease();
    console.log("Live production checks passed for DE/EN learning, Worlds sign-in and cross-project sign-out.");
  } catch (error) {
    if (previousVersion) console.error(`Restore the previous Sprachwelten version if needed: ${previousVersion}`);
    throw error;
  }
}
