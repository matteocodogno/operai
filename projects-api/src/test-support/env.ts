/**
 * `bun test` preload (bunfig.toml): the test environment, set before any module reads
 * `src/lib/env` (which validates at import and exits the process on failure).
 *
 * DATABASE_URL: the suite TRUNCATEs tables, so it must never run against the dev
 * database. Whatever DATABASE_URL the shell provides (direnv builds it for `projects`),
 * the tests use the same server's `<name>_test` database; with none, the local compose
 * Postgres' `projects_test`. Create it once with `bun run db:deploy` pointed at it.
 *
 * Everything else is set unconditionally: a developer's real AUTH_* or service-client
 * values must not leak into assertions.
 */

export const TEST_ISSUER = "http://localhost:3001";
export const TEST_AUDIENCE = "operai-suite";
export const TEST_KID = "operai-auth-rs256-v1-test";
/** crm-api is faked by test-support/world.ts's fetch stub, at this origin. */
export const TEST_CRM_URL = "http://crm.test";
/** activities-api is faked by test-support/activitiesFake.ts, at this origin (specs/20261221-service-desk-portal). */
export const TEST_ACTIVITIES_URL = "http://activities.test";
/** estimai-api is faked by test-support/world.ts's fetch stub, at this origin (specs/20261103-projects-handoff). */
export const TEST_ESTIMAI_URL = "http://estimai.test";

/** The guests' portal origin (specs/20261221-service-desk-portal): the only origin `/portal/v1/*` answers with CORS. */
export const TEST_DESK_PORTAL_URL = "https://desk.test";
/** notify-api is faked by test-support/notifyEmailFake.ts, at this origin; only a test that injects a sender reaches it. */
export const TEST_NOTIFY_URL = "http://notify.test";

function testDatabaseUrl(): string {
  const url = new URL(process.env["DATABASE_URL"] ?? "postgresql://postgres:postgres@localhost:5435/projects_test");
  const name = url.pathname.replace(/^\//, "");
  if (!name.endsWith("_test")) url.pathname = `/${name || "projects"}_test`;
  return url.toString();
}

process.env["DATABASE_URL"] = testDatabaseUrl();
process.env["ALLOWED_ORIGINS"] = "http://localhost:5173";
process.env["AUTH_JWKS_URL"] = `${TEST_ISSUER}/auth/jwks`;
process.env["AUTH_ISSUER"] = TEST_ISSUER;
process.env["AUTH_AUDIENCE"] = TEST_AUDIENCE;
process.env["AUTH_BASE_URL"] = TEST_ISSUER;
process.env["NODE_ENV"] = "test";
// The sign-up domains a desk's list refuses (specs/20261221-service-desk AC-2.2); pinned so a developer's real value cannot leak in.
process.env["ALLOWED_SIGNUP_DOMAINS"] = "welld.ch,welld.it";
process.env["CRM_INTERNAL_URL"] = TEST_CRM_URL;
process.env["ESTIMAI_INTERNAL_URL"] = TEST_ESTIMAI_URL;
process.env["ACTIVITIES_INTERNAL_URL"] = TEST_ACTIVITIES_URL;
// The portal's own values (specs/20261221-service-desk-portal): pinned, so a developer's real ones cannot leak into assertions.
// The pepper is made here from a sentence that says what it is; it is no secret. The test session route stays off: a test that
// needs it mounts it itself.
process.env["DESK_PORTAL_URL"] = TEST_DESK_PORTAL_URL;
process.env["DESK_CODE_PEPPER"] = Buffer.from("a test pepper, not a secret, 32+ bytes").toString("base64");
delete process.env["ENABLE_TEST_AUTH"];
// Unset: guests of a desk with no title of its own see the built-in one in every assertion (T30).
delete process.env["DESK_DEFAULT_TITLE"];
// Unset: projects-api's own /system/* routes then refuse every request (fail closed); their tests
// inject the audience they need. A developer's real value must not leak into assertions.
delete process.env["SERVICE_AUDIENCE"];
process.env["SERVICE_CLIENT_ID"] = "projects-api";
process.env["SERVICE_CLIENT_SECRET"] = "test-service-client-secret-of-32-chars-or-more";
