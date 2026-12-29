/**
 * The title guests see (specs/20261221-service-desk-portal US-10, T29; AC-10.3, AC-10.4; plan § The title rule): the name at
 * the top of the portal and on a guest's emails. Not a ticket's title.
 *
 * A title in which nothing can be seen is no title (D52): it would leave the portal's header blank.
 *
 * One rule for the deployment's default (`DESK_DEFAULT_TITLE`, src/lib/env.ts) and for a desk's own (`PATCH` of the desk), so
 * the two can never disagree. It reads no configuration: the default in force is `env.DESK_DEFAULT_TITLE`, and what a guest of
 * a desk sees is `desk.title ?? env.DESK_DEFAULT_TITLE`.
 */

/** The default where the deployment sets none (A28). notify-api and the portal write the same words as their last resort. */
export const BUILT_IN_TITLE = "Service desk WellD";

/** Counted in Unicode code points, as Postgres's `char_length` counts them (CHECK `service_desk_title_length`). */
export const TITLE_MAX = 60;

/** Every control character, half a surrogate pair, and the Unicode line and paragraph separators. */
const REFUSED = /[\p{Cc}\p{Cs}\u2028\u2029]/u;

/**
 * At least one character that can be seen (D52): anything but default-ignorable and format characters, spaces and the blank
 * Braille cell. The same pattern is in projects-ui (`src/lib/desk.ts`), tested on the same cases.
 */
const SEEN = /[^\p{Default_Ignorable_Code_Point}\p{Cf}\p{White_Space}\u2800]/u;

export type ParsedDeskTitle =
  /** `title: null` = none: the value was empty, or nothing in it can be seen. */
  | { readonly ok: true; readonly title: string | null }
  | { readonly ok: false; readonly reason: "character" | "too_long" };

/**
 * In this order: a refused character anywhere, then the outer spaces go, then a title in which nothing can be seen is none, the
 * empty one included, then the count. Nothing is cut, and a title with one visible character keeps its invisible ones.
 */
export function parseDeskTitle(raw: string): ParsedDeskTitle {
  if (REFUSED.test(raw)) return { ok: false, reason: "character" };
  const title = raw.trim();
  if (!SEEN.test(title)) return { ok: true, title: null };
  if ([...title].length > TITLE_MAX) return { ok: false, reason: "too_long" };
  return { ok: true, title };
}
