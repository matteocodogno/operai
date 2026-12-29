/**
 * The address of a desk guest (specs/20261221-service-desk-portal T8; plan § API contracts, "Address shape"; base AC-2.1). One
 * rule for adding to a list and for signing in. Its local part is the one notify-api accepts for the desk templates
 * (`notify-api/src/system/emails.schemas.ts`), so a listed guest can always be sent a code. Entries already stored are not
 * re-checked.
 */

import { z } from "@hono/zod-openapi";

/**
 * Printable ASCII, checked on what was typed BEFORE lower-casing: a non-ASCII character can lower-case into ASCII (the Kelvin
 * sign becomes `k`), and an address that looks like another in a different script is not an address here.
 */
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

/** Unquoted atoms joined by single dots: no space, comma, quote, bracket, backslash or second `@`, so never a list. */
const ATOM = "[a-z0-9!#$%&'*+/=?^_{|}~-]+";
/** A local part of 1 to 64 characters, then a dotted DNS-style domain. */
const ADDRESS = new RegExp(`^(?=[^@]{1,64}@)${ATOM}(\\.${ATOM})*@[a-z0-9-]+(\\.[a-z0-9-]+)+$`);

const INVALID = "Enter a valid email address";

/**
 * Trimmed and lower-cased, 3 to 254 characters: the stored form, equal to what Postgres' `lower()` makes of it (the
 * `desk_guest_email_shape` CHECK). The messages never repeat the value.
 */
export const GuestEmailSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(3, "Enter an email address").max(254, "That email address is too long").regex(PRINTABLE_ASCII, INVALID))
  .transform((value) => value.toLowerCase())
  .pipe(z.string().regex(ADDRESS, INVALID));
