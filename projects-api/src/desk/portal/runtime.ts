/**
 * What the portal takes from outside a request: the time and the pepper (specs/20261221-service-desk-portal T8). Both can be
 * changed by a test; nothing else writes them.
 */

import { env } from "../../lib/env";

const fromEnv = (): Buffer | undefined => (env.DESK_CODE_PEPPER ? Buffer.from(env.DESK_CODE_PEPPER, "base64") : undefined);

let offsetMs = 0;
let pepper = fromEnv();

export const portalNow = (): Date => new Date(Date.now() + offsetMs);

/** The key of a sign-in code's HMAC, or `undefined` where the desk is not configured. */
export const codePepper = (): Buffer | undefined => pepper;

export function advancePortalClockForTests(ms: number): void {
  offsetMs += ms;
}

export function __setPortalSettingsForTests(over: { pepper: Buffer | undefined }): void {
  pepper = over.pepper;
}

export function __resetPortalForTests(): void {
  offsetMs = 0;
  pepper = fromEnv();
}
