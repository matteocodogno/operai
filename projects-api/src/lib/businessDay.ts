/**
 * What "today" is for an hour package (specs/20261112-project-hours T3; plan § Components, AC-1.1, AC-1.9): a day in
 * `Europe/Zurich`, the business's own calendar, never UTC. It is the rule of hours-api `src/entries/today.ts` (a day on
 * which hours are recorded is a Zurich day), so a package's current period and the entries that fall in it agree around
 * midnight UTC: at 23:30Z on 12 November a person recording hours is already on the 13th, and so is the package.
 *
 * The rule itself (the zone and `todayIn`) is a byte-identical copy of hours-api's, between the `zurichDay` markers;
 * `scripts/check-shared-copies.ts` (`mise run shared:check`) fails when the two drift. A change is a change to both files in
 * one commit.
 *
 * The clock is the one thing here that is outside the system: `businessDay` takes the instant as a parameter, and without
 * one reads the process's clock, which a test can fix (`__setClockForTests`).
 */

// shared-copy:begin zurichDay
/** The business's calendar (wellD operates in Italy and Switzerland, both Central European Time). */
export const BUSINESS_ZONE = "Europe/Zurich";

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    // `formatToParts` and numeric parts, so the result does not depend on a locale's date pattern.
    formatter = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The calendar day it is at `now` in `timeZone`, as `YYYY-MM-DD`. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const part = (type: "year" | "month" | "day"): string => {
    const found = formatterFor(timeZone)
      .formatToParts(now)
      .find((candidate) => candidate.type === type);
    if (found === undefined) throw new Error(`todayIn: no ${type} for ${timeZone}`);
    return found.value;
  };
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}
// shared-copy:end zurichDay

let clock: () => Date = () => new Date();

/** The calendar day it is at `now` (default: the process's clock) in Europe/Zurich, as `YYYY-MM-DD`. */
export function businessDay(now: Date = clock()): string {
  return todayIn(BUSINESS_ZONE, now);
}

/** Test seam: `null` puts the real clock back. */
export function __setClockForTests(now: (() => Date) | null): void {
  clock = now ?? (() => new Date());
}
