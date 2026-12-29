/**
 * Zod schemas for POST /system/emails (T3, specs/20260713-user-invitations,
 * plan.md §API contracts, ADR 20260714-notify-api-email-channel-service-trust; extended by T7,
 * specs/20260719-refund-monthly-processing, ADR 20260719-refund-batch-signed-link-email-delivery for `refund_batch_compiled`).
 *
 * `template` is a closed enum (EMAIL_TEMPLATES, src/channels/email.channel.ts)
 * — an unrecognised template name is a 400, never silently accepted. `data`
 * is **per-template**: a discriminated union keyed on the sibling `template`
 * field, so each template only accepts its own fixed field set (an
 * `invitation` body can't smuggle `refund_batch_compiled` fields or vice
 * versa). Every `data.*` field is the ONLY variable input a template
 * renders; all are escaped at render time (system/emailTemplates.ts), not
 * here — this file only bounds their shape.
 */

import { z } from "zod";
import { EMAIL_TEMPLATES } from "@/channels/email.channel";
import { NO_NUL, hasNoNul } from "@/lib/nulInput";
import { IdempotencyKeySchema } from "./notifications.schemas";

export const SendEmailTemplateSchema = z.enum(EMAIL_TEMPLATES);

export const SendEmailDataSchema = z.object({
  inviteUrl: z.string().min(1, "data.inviteUrl is required").max(2000).refine(hasNoNul, NO_NUL),
  inviterName: z.string().min(1, "data.inviterName is required").max(200).refine(hasNoNul, NO_NUL),
  // Accepts both a bare-Z and an offset ISO 8601 datetime (auth may format
  // either way) — see plan.md's `expiresAt: "2026-07-16T10:00:00Z"` example.
  expiresAt: z
    .string()
    .datetime({ offset: true, message: "data.expiresAt must be ISO 8601" }),
});

// specs/20260719-refund-monthly-processing T7 (plan.md §Email, ADR 20260719-refund-batch-signed-link-email-delivery) —
// `refund_batch_compiled`'s `data` shape. `batchUrl` is an in-app deep link
// (`<REFUND_APP_BASE_URL>/refund/batches/<id>`), never a storage/presigned
// URL (ADR 20260719-refund-batch-signed-link-email-delivery) — validated only as a well-formed URL string here, its
// origin is refund-api's concern, not this channel's.
export const RefundBatchCompiledDataSchema = z.object({
  batchUrl: z
    .string()
    .min(1, "data.batchUrl is required")
    .max(2000)
    .refine(hasNoNul, NO_NUL)
    .url("data.batchUrl must be a valid URL"),
  batchReference: z.string().min(1, "data.batchReference is required").max(200).refine(hasNoNul, NO_NUL),
  cutoff: z
    .string()
    .datetime({ offset: true, message: "data.cutoff must be ISO 8601" }),
  generatedAt: z
    .string()
    .datetime({ offset: true, message: "data.generatedAt must be ISO 8601" }),
  requestCount: z
    .number()
    .int("data.requestCount must be an integer")
    .nonnegative("data.requestCount must be >= 0"),
});

// specs/20260716-refund-service AC-3.6 (email channel extension) — the decision
// emails' `data` shapes. `requestUrl` is an in-app deep link
// (`<REFUND_APP_BASE_URL>/refund/requests/<id>`), the same posture as
// `batchUrl` above: the employee signs in and passes the ordinary ownership
// check before seeing anything, so the mail itself carries no attachment and
// no standalone access.
//
// The two shapes are deliberately NOT unified. `approvedTotals` exists only
// on the approved variant — a rejected request has nothing approved — so
// merging them would make the money field optional and let a "rejected"
// payload carry totals. Splitting keeps each template's field set closed,
// which is this file's whole point.
const ApprovedTotalSchema = z.object({
  currency: z.enum(["EUR", "CHF", "USD", "GBP"]),
  // Integer minor units, never a formatted string (CLAUDE.md money handling,
  // ADR 20260720-mileage-rate-money-precision-integer-micros) — rendering to "CHF 2156,00" happens at template render time.
  // Signed: an approved total is never negative today, but bounding it here
  // rather than assuming is cheaper than a corrupted email.
  amountCents: z
    .number()
    .int("data.approvedTotals[].amountCents must be an integer")
    .nonnegative("data.approvedTotals[].amountCents must be >= 0"),
});

const RequestUrlSchema = z
  .string()
  .min(1, "data.requestUrl is required")
  .max(2000)
  .refine(hasNoNul, NO_NUL)
  .url("data.requestUrl must be a valid URL");

const DecidedAtSchema = z
  .string()
  .datetime({ offset: true, message: "data.decidedAt must be ISO 8601" });

export const RefundDecisionApprovedDataSchema = z.object({
  requestUrl: RequestUrlSchema,
  decidedAt: DecidedAtSchema,
  // One entry per currency on the request (a request's lines may straddle
  // currencies — specs/20260716-refund-service's 2026-07-17 amendment). Capped at the four
  // supported currencies so a malformed caller cannot inflate the body.
  approvedTotals: z.array(ApprovedTotalSchema).min(1).max(4),
});

export const RefundDecisionRejectedDataSchema = z.object({
  requestUrl: RequestUrlSchema,
  decidedAt: DecidedAtSchema,
  // Deliberately NO `rejectionMotivation`: the motivation stays in the app,
  // behind sign-in, rather than being copied into an inbox. The email's job
  // is to make the decision impossible to miss and link to the detail.
});

// specs/20261117-legal-entities T57 (AC-9.11, AC-9.12; plan "Amendment 2026-11-17 after security review" G5) —
// `legal_entity_change`'s `data`. STRICT and CLOSED: every member is an enum, a number, a timestamp, one bounded
// address (the author's account email, D9) or an IBAN token whose only free-form member is four characters. There is no member that can
// hold a legal name, a VAT number, an address, a contacts line or more than the last 4 characters of an IBAN, so
// AC-9.12 is enforced by the receiver as well as by the sender. An extra member is a 400 (`strictObject`).
export const LEGAL_ENTITIES = ["welld_it", "welld_ch"] as const;
/** Closed order = the order the notice lists them in. */
export const LEGAL_ENTITY_PROTECTED_NAMES = ["legalName", "vatNumber", "iban"] as const;
export const LEGAL_ENTITY_OTHER_NAMES = ["address.it", "address.en", "contacts.it", "contacts.en"] as const;

const IbanTokenSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("none") }),
  z.strictObject({ state: z.literal("set") }),
  z.strictObject({
    state: z.literal("tail"),
    last4: z.string().regex(/^[A-Z0-9]{4}$/, "data.iban last4 must be 4 characters, A-Z or 0-9"),
  }),
]);

const isUnique = (names: readonly string[]): boolean => new Set(names).size === names.length;

export const LegalEntityChangeDataSchema = z
  .strictObject({
    entity: z.enum(LEGAL_ENTITIES),
    action: z.enum(["save", "restore"]),
    // The version a restore copied from; null for a save.
    restoredFrom: z.number().int().min(1).max(2147483647).nullable(),
    // specs/20261117-legal-entities T79 (D9, plan J4): the author's account email as recorded when the version was
    // stored, by the same rule as `to` (ToSchema below); null = "no email address on record". Required. There is no
    // display name member: `actorName` is an unknown member of this strict object, so a caller that sends it gets a
    // 400. The 400 names the path and the message only, never the value (zod issues carry no input).
    actorEmail: z.string().email("data.actorEmail must be an email address").max(320).nullable(),
    storedAt: z.string().datetime({ offset: true, message: "data.storedAt must be ISO 8601" }),
    version: z.number().int().min(1).max(2147483647),
    protectedChanged: z.array(z.enum(LEGAL_ENTITY_PROTECTED_NAMES)).min(1).max(3).refine(isUnique, "names must be unique"),
    otherChanged: z.array(z.enum(LEGAL_ENTITY_OTHER_NAMES)).max(4).refine(isUnique, "names must be unique"),
    iban: z.strictObject({ old: IbanTokenSchema, new: IbanTokenSchema }).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.action === "restore" && data.restoredFrom === null) {
      ctx.addIssue({ code: "custom", path: ["restoredFrom"], message: "a restore names the version it restored" });
    }
    if (data.action === "save" && data.restoredFrom !== null) {
      ctx.addIssue({ code: "custom", path: ["restoredFrom"], message: "a save has no restoredFrom" });
    }
    // `iban` is present if and only if the IBAN changed: its tails are the only values a notice may carry.
    const ibanChanged = data.protectedChanged.includes("iban");
    if (ibanChanged && data.iban === undefined) {
      ctx.addIssue({ code: "custom", path: ["iban"], message: "data.iban is required when iban changed" });
    }
    if (!ibanChanged && data.iban !== undefined) {
      ctx.addIssue({ code: "custom", path: ["iban"], message: "data.iban is only accepted when iban changed" });
    }
  });

// specs/20261221-service-desk-portal T2 (plan § notify-api: templates and policy) — the desk guest's emails. STRICT and
// CLOSED: no member can hold a link or an address, and the only free text is the desk's name and its title. The portal
// link is built from notify-api's own DESK_PORTAL_URL, so a caller cannot send one (an extra `url` member is a 400).

// T28 (US-10): the title guests see, shown in the header and the footer and as the sender's name. 120 UTF-16 units:
// wide enough for every title projects-api accepts (60 code points). It is any text: what it may do in `from` is
// limited where `from` is built (channels/senderName.ts), not here. Absent: DESK_BRAND.
const DeskTitleSchema = z.string().min(1, "data.title must not be empty").max(120).refine(hasNoNul, NO_NUL).optional();

export const DeskAccessDataSchema = z.strictObject({
  // The project's name (projects-api `project.name`, VarChar(200)).
  deskName: z.string().min(1, "data.deskName is required").max(200).refine(hasNoNul, NO_NUL),
  title: DeskTitleSchema,
});

export const DeskSignInCodeDataSchema = z.strictObject({
  // 8 digits, made by projects-api. The regex is anchored, so no other text can travel in this member.
  code: z.string().regex(/^\d{8}$/, "data.code must be 8 digits"),
  validMinutes: z.literal(10),
  title: DeskTitleSchema,
});

const ToSchema = z.string().email("to must be a valid email address").max(320);

// specs/20261221-service-desk-portal T2 — `to` of the two desk guest templates is what a desk's list can hold, which is
// wider than ToSchema (zod's email rule refuses `r&d@…` or a punycode top-level domain, so a listed guest would never
// get a code): a local part of unquoted atoms, 1 to 64 characters, no leading, trailing or double dot (plan § API
// contracts "Address shape"), and projects-api's domain rule. No space, comma, quote, bracket or second `@`, so the
// string is one address and never a list.
const GUEST_ATOM = "[a-z0-9!#$%&'*+/=?^_{|}~-]+";
const GUEST_ADDRESS = new RegExp(`^(?=[^@]{1,64}@)${GUEST_ATOM}(\\.${GUEST_ATOM})*@[a-z0-9-]+(\\.[a-z0-9-]+)+$`, "i");
const GuestToSchema = z
  .string()
  .max(254, "to must be a valid email address")
  .regex(GUEST_ADDRESS, "to must be a valid email address");

// specs/20261117-legal-entities T56 (AC-9.13, plan G5): a recipient is named either by a raw address (`to`, the
// way every template has always been addressed) or, for a template that allows it, by an auth user id
// (`recipientId`, notify-api resolves the address — ADR 20261101-notify-api-resolves-email-notice-address-from-auth).
// Exactly one of the two, checked below for every template; WHICH templates accept `recipientId` is policy, not
// shape, and lives with the route (emails.routes.ts, EMAIL_TEMPLATE_POLICY) so a template cannot widen it by
// accident. The shared members of every variant:
const RecipientIdSchema = z
  .string()
  .min(1, "recipientId must not be empty")
  .max(200, "recipientId must be at most 200 characters")
  .refine(hasNoNul, NO_NUL);

const envelope = {
  to: ToSchema.optional(),
  recipientId: RecipientIdSchema.optional(),
  // Repeat protection (T56, AC-9.14): scoped by notify-api to the calling service.
  idempotencyKey: IdempotencyKeySchema.optional(),
};

export const SendEmailRequestSchema = z
  .discriminatedUnion("template", [
    z.object({
      ...envelope,
      template: z.literal("invitation"),
      data: SendEmailDataSchema,
    }),
    z.object({
      ...envelope,
      template: z.literal("invitation_resend"),
      data: SendEmailDataSchema,
    }),
    z.object({
      ...envelope,
      template: z.literal("refund_batch_compiled"),
      data: RefundBatchCompiledDataSchema,
    }),
    z.object({
      ...envelope,
      template: z.literal("refund_decision_approved"),
      data: RefundDecisionApprovedDataSchema,
    }),
    z.object({
      ...envelope,
      template: z.literal("refund_decision_rejected"),
      data: RefundDecisionRejectedDataSchema,
    }),
    z.object({
      ...envelope,
      template: z.literal("legal_entity_change"),
      data: LegalEntityChangeDataSchema,
    }),
    z.object({
      ...envelope,
      to: GuestToSchema.optional(),
      template: z.literal("desk_access"),
      data: DeskAccessDataSchema,
    }),
    z.object({
      ...envelope,
      to: GuestToSchema.optional(),
      template: z.literal("desk_sign_in_code"),
      data: DeskSignInCodeDataSchema,
    }),
  ])
  // `to` and `recipientId` together, or neither: 400 (the same body shape as any other schema failure).
  .superRefine((value, ctx) => {
    const hasTo = value.to !== undefined;
    const hasRecipient = value.recipientId !== undefined;
    if (hasTo === hasRecipient) {
      ctx.addIssue({
        code: "custom",
        path: [hasTo ? "recipientId" : "to"],
        message: hasTo
          ? "send either to or recipientId, not both"
          : "to or recipientId is required",
      });
    }
  });

export type SendEmailRequest = z.infer<typeof SendEmailRequestSchema>;

// `skipped` and `reason` arrive with `recipientId` (T56): no address means no delivery row, so `deliveryId` is
// absent then. For a `to` send the answer is what it has always been.
export const EMAIL_SKIP_REASONS = ["recipient_inactive", "not_configured"] as const;
export const EMAIL_FAIL_REASONS = ["contact_lookup_failed"] as const;
export const SendEmailResponseSchema = z.object({
  deliveryId: z.string().optional(),
  status: z.enum(["sent", "failed", "skipped"]),
  error: z.string().optional(),
  reason: z.enum([...EMAIL_SKIP_REASONS, ...EMAIL_FAIL_REASONS]).optional(),
});
