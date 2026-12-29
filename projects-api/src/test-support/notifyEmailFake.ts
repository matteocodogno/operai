/**
 * A fake notify-api `POST /system/emails` (specs/20261221-service-desk-portal), written from
 * `notify-api/src/system/emails.schemas.ts`: the desk templates' strict `data`, the guest address shape, the idempotency key.
 * A body notify-api would refuse is a 400 here. Reached through test-support/world.ts's fetch stub.
 */

import { z } from "zod";

const ATOM = "[a-z0-9!#$%&'*+/=?^_{|}~-]+";
const To = z
  .string()
  .max(254)
  .regex(new RegExp(`^(?=[^@]{1,64}@)${ATOM}(\\.${ATOM})*@[a-z0-9-]+(\\.[a-z0-9-]+)+$`, "i"));
const IdempotencyKey = z.string().min(1).max(200).regex(/^[A-Za-z0-9._:-]+$/);

const envelope = { to: To, idempotencyKey: IdempotencyKey.optional() };
/** As notify-api takes it: left out, or 1 to 120 characters; `null`, `""` and a NUL are a 400. */
const Title = z.string().min(1).max(120).refine((title) => !title.includes("\u0000")).optional();
const SignInCode = z.strictObject({
  ...envelope,
  template: z.literal("desk_sign_in_code"),
  data: z.strictObject({ code: z.string().regex(/^\d{8}$/), validMinutes: z.literal(10), title: Title }),
});
const Access = z.strictObject({
  ...envelope,
  template: z.literal("desk_access"),
  data: z.strictObject({ deskName: z.string().min(1).max(200), title: Title }),
});
const Request = z.discriminatedUnion("template", [SignInCode, Access]);

export type SentEmail = z.infer<typeof SignInCode>;
export type SentAccessEmail = z.infer<typeof Access>;

export const notifyEmails = {
  /** Every sign-in code email accepted, in order. */
  sent: [] as SentEmail[],
  /** Every access email accepted, in order (an add sends one). */
  access: [] as SentAccessEmail[],
  /** Every call, accepted or not. */
  calls: 0,
  authorizations: [] as string[],
  /** The `status` of the answer. */
  status: "sent" as "sent" | "failed" | "skipped",
  /** The `reason` of the answer, as notify-api gives one on a `skipped` (`not_configured`). */
  reason: undefined as string | undefined,
  /** A status other than 200 answers with a Problem and records nothing. */
  httpStatus: 200,
  /** Throw, as a broken connection does. */
  down: false,
  /** Keeps every answer pending until it settles. */
  hold: null as Promise<void> | null,
};

export async function fakeNotifyEmails(init: RequestInit | undefined, serviceJwt: string): Promise<Response> {
  notifyEmails.calls++;
  const authorization = new Headers(init?.headers).get("Authorization") ?? "";
  notifyEmails.authorizations.push(authorization);
  if (notifyEmails.hold) await notifyEmails.hold;
  if (notifyEmails.down) throw new TypeError("connection refused");
  if (authorization !== `Bearer ${serviceJwt}`) return Response.json({ status: 401 }, { status: 401 });
  if (notifyEmails.httpStatus !== 200) return Response.json({ status: notifyEmails.httpStatus }, { status: notifyEmails.httpStatus });
  const parsed = Request.safeParse(JSON.parse(String(init?.body)));
  if (!parsed.success) return Response.json({ status: 400 }, { status: 400 });
  if (parsed.data.template === "desk_access") notifyEmails.access.push(parsed.data);
  else notifyEmails.sent.push(parsed.data);
  // A skip has no delivery row, so no id (notify-api `SendEmailResponseSchema`).
  if (notifyEmails.status === "skipped") return Response.json({ status: "skipped", reason: notifyEmails.reason });
  return Response.json({ deliveryId: `delivery-${notifyEmails.calls}`, status: notifyEmails.status });
}

export function resetNotifyEmailFake(): void {
  Object.assign(notifyEmails, { sent: [], access: [], calls: 0, authorizations: [], status: "sent", reason: undefined, httpStatus: 200, down: false, hold: null });
}
