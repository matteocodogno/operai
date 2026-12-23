/**
 * Shared test-only cleanup helper (T2, specs/20261006-hardware-inventory).
 *
 * TRUNCATE, not DELETE: TRUNCATE does not fire the row-level `BEFORE DELETE`
 * trigger on the append-only tables (depreciation_rule, fiscal_year, asset_year_figure,
 * asset_event, office_change — ADR 20260716-immutable-financial-audit-trail-refund/0024/0046). Since migration
 * 20261223100100 they also carry statement-level BEFORE TRUNCATE guards, which teardown disables inside its own
 * transaction (`ALTER TABLE … DISABLE TRIGGER`, rolled back on failure); production code never does. Mirrors
 * `refund-api/src/test-support/dbCleanup.ts`.
 *
 * Every table is listed explicitly rather than left to CASCADE: asset_event,
 * asset_year_figure and assignment carry no foreign key to asset, so
 * truncating "asset" alone would leave them behind.
 *
 * `depreciation_rule` is the one table that is NOT simply emptied: the two
 * launch rules (AC-6.6) are migration data, and every schedule resolves its
 * rule from that table (ADR 20261006-depreciation-derived-on-read-closed-years-snapshotted), so a test database with no rules would turn
 * every later route test into "no rule in force". The cleanup therefore
 * truncates it and puts the two launch rows straight back, with the same ids
 * and values as the initial migration. `immutability.test.ts` asserts those
 * values, so a drift between this copy and the migration fails there.
 */

import { db } from "../lib/db";

/** The launch rules of AC-6.6, exactly as the initial migration seeds them. */
export const LAUNCH_RULES = [
  {
    id: "rule_launch_welld_ch",
    entity: "welld_ch",
    usefulLifeYears: 3,
    firstYearShare: "full",
    lowValueThresholdCents: null,
    residualCents: 100,
  },
  {
    id: "rule_launch_welld_it",
    entity: "welld_it",
    usefulLifeYears: 5,
    firstYearShare: "half",
    lowValueThresholdCents: 51646,
    residualCents: 0,
  },
] as const;

export const LAUNCH_RULE_ACTOR = "system:launch-seed";
export const LAUNCH_RULE_EFFECTIVE_FROM = "2000-01-01";

/** Mirrors the seed of migration 20261118100000_offices (specs/20261006-hardware-inventory US-14). */
export const SEEDED_OFFICES = [
  { id: "office_ch_agno", name: "CH - Agno", entity: "welld_ch" },
  { id: "office_ch_lugano", name: "CH - Lugano", entity: "welld_ch" },
  { id: "office_yoroom_milano", name: "YoRoom - Milano", entity: "welld_it" },
] as const;

/**
 * The tables whose `<table>_no_truncate` trigger refuses a statement-level wipe (migration 20261223100100). Test
 * teardown disables exactly these inside its own transaction; production code never does.
 */
export const TRUNCATE_GUARDED = ["depreciation_rule", "fiscal_year", "asset_year_figure", "asset_event", "office_change"] as const;

export async function truncateInventoryTables(): Promise<void> {
  await db.$transaction(async (tx) => {
    for (const table of TRUNCATE_GUARDED) await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${table}_no_truncate"`);
    await tx.$executeRawUnsafe(
      'TRUNCATE TABLE "office_change", "asset_event", "asset_year_figure", "fiscal_year", "depreciation_rule", "assignment", "asset", "invoice_file", "office" RESTART IDENTITY CASCADE',
    );
    for (const table of TRUNCATE_GUARDED) await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${table}_no_truncate"`);
  });
  // The offices the migration seeds, so every test starts from what production starts from.
  for (const office of SEEDED_OFFICES) {
    await db.$executeRawUnsafe(
      `INSERT INTO "office" ("id", "name", "entity", "updatedAt") VALUES ($1, $2, $3::"Entity", CURRENT_TIMESTAMP)`,
      office.id,
      office.name,
      office.entity,
    );
  }
  for (const rule of LAUNCH_RULES) {
    await db.$executeRawUnsafe(
      `INSERT INTO "depreciation_rule"
         ("id", "entity", "effectiveFrom", "usefulLifeYears", "firstYearShare",
          "lowValueThresholdCents", "residualCents", "createdByUserId", "createdByEmail")
       VALUES ($1, $2::"Entity", DATE '${LAUNCH_RULE_EFFECTIVE_FROM}', $3, $4::"FirstYearShare", $5, $6, $7, $7)`,
      rule.id,
      rule.entity,
      rule.usefulLifeYears,
      rule.firstYearShare,
      rule.lowValueThresholdCents,
      rule.residualCents,
      LAUNCH_RULE_ACTOR,
    );
  }
}
