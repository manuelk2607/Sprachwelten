import { worldsProductionOrigin } from "../lib/worlds-production.ts";

const legacySessions = `WITH eligible AS (
  SELECT a.legacy_user_id
  FROM public.worlds_project_accounts a
  JOIN neon_auth."user" u ON u.id = a.legacy_user_id
  WHERE a.kind = 'legacy' AND a.legacy_login_eligible AND a.legacy_cutover_at IS NULL
    AND NOT a.disabled AND (u.banned IS DISTINCT FROM true OR u."banExpires" <= now())
)
SELECT (SELECT count(*)::int FROM neon_auth.session s
        JOIN eligible a ON a.legacy_user_id::text = s."userId"::text
        WHERE s."expiresAt" > now()) AS active_unlinked_sessions,
       (SELECT count(*)::int FROM public.worlds_legacy_sessions
        WHERE expires_at > now()) AS retained_grants`;

export async function assertWorldsCutoverReady(
  query: (statement: string) => Promise<Record<string, unknown>[]>,
  request = fetch,
) {
  const response = await request(`${worldsProductionOrigin}/api/auth/get-session`, {
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(8_000),
  });
  const session = await response.json() as { code?: unknown } | null;
  if (response.status === 403 && session?.code === "WORLDS_SIGN_IN_REQUIRED") return;
  if (response.status !== 200 || session !== null) {
    throw new Error("Could not verify the currently deployed Sprachwelten sign-in mode before upload.");
  }

  const [row] = await query(legacySessions);
  const active = row?.active_unlinked_sessions;
  const retained = row?.retained_grants;
  if (typeof active !== "number" || typeof retained !== "number") {
    throw new Error("Could not verify Sprachwelten legacy session counts before upload.");
  }
  if (active > 0 || retained > 0) {
    throw new Error(`Sprachwelten cutover paused: ${active} active legacy sessions and ${retained} retained grants. Wait for them to expire before uploading.`);
  }
  console.log("Sprachwelten cutover check passed without active legacy sessions or retained grants.");
}
