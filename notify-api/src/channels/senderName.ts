/**
 * The sender name of the desk guests' emails (specs/20261221-service-desk-portal T28; D50, plan § The sender name).
 *
 * The name is text a colleague typed (a desk's title) and it goes into `from`. The address always comes from
 * notify-api's own RESEND_FROM, and the name is made unable to end itself: after `safeName` it holds no line break, no
 * quote (`"` becomes `＂`), no backslash (`＼`), no angle bracket (`＜`, `＞`) and no at sign (`＠`), so the whole `from`
 * has at most one `@`, one `<` and one `>`, all from the setting, and quotes only at the name's two ends. Nor does it
 * hold `=?` (that `=` becomes `＝`): it opens an RFC 2047 encoded word, which a mail program that decodes it between
 * quotes would show as any of those characters. Nothing here relies on the caller having checked the name.
 *
 * Pure but for one log line, which never holds the setting or the name.
 */

/** U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069: what reverses or isolates the reading direction. */
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/**
 * The emails leave these out wherever a title is shown: a mail program prints the address right after the sender's name,
 * and an unclosed override would show it reversed. They have no shape of their own, so no visible character is lost.
 */
export const stripDirectionMarks = (text: string): string => text.replace(DIRECTION_MARKS, "");

/** Control characters (C0, DEL, C1), half a surrogate pair, and the line and paragraph separators. */
const UNPRINTABLE = /[\p{Cc}\p{Cs}\u2028\u2029]/gu;

/** The full-width twins of the five characters that could end a name or start an address. */
const TWINS: Readonly<Record<string, string>> = { '"': "＂", "\\": "＼", "<": "＜", ">": "＞", "@": "＠" };

/** The `=` of an `=?`. It is looked for after the characters that are left out have gone, which could join the two. */
const ENCODED_WORD_START = /=(?=\?)/g;

const safeName = (name: string): string =>
  stripDirectionMarks(name.replace(UNPRINTABLE, ""))
    .replace(/["\\<>@]/g, (character) => TWINS[character]!)
    .replace(ENCODED_WORD_START, "＝")
    .trim();

/** One plain address: no space, control, bracket, comma, quote or second `@`, so it can never be read as a list. */
const ONE_ADDRESS = /^[^\s\p{Cc}<>()[\]\\,;:"@]+@[^\s\p{Cc}<>()[\]\\,;:"@]+$/u;

/** What Resend documents unquoted; anything else is safer between quotes. */
const PLAIN_WORDS = /^[\p{L}\p{N} ]+$/u;

/** The address of RESEND_FROM, which is `address` or `Name <address>`; `undefined` if it is not exactly one. */
const addressOf = (resendFrom: string): string | undefined => {
  const value = resendFrom.trim();
  const address = (/<([^<]*)>$/.exec(value)?.[1] ?? value).trim();
  return ONE_ADDRESS.test(address) ? address : undefined;
};

/**
 * `from` for an email that carries its own sender name: `Name <address>`, `"Name" <address>`, or the address alone for
 * a name with nothing left in it. A setting whose address cannot be told apart is used as it is: a RESEND_FROM that
 * works today must not stop working.
 */
export const fromWithSenderName = (resendFrom: string, senderName: string): string => {
  const address = addressOf(resendFrom);
  if (address === undefined) {
    console.warn("[email] RESEND_FROM is not exactly one address: sent without the sender name");
    return resendFrom;
  }
  const name = safeName(senderName);
  if (name === "") return address;
  return PLAIN_WORDS.test(name) ? `${name} <${address}>` : `"${name}" <${address}>`;
};
