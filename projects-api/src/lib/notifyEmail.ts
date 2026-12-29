/**
 * Emails to desk guests (specs/20261221-service-desk-portal T8, T9): notify-api's `POST /system/emails` as
 * `system:projects-api` (scope `emails.send`). The one personal value is the recipient; the one secret is the sign-in code.
 * Neither is ever logged, and no idempotency key holds an address. Both emails are given the title they show as sender name,
 * header and footer (US-10): notify-api knows no desk and no default of this deployment.
 *
 * Nothing here throws. The sign-in code is sent in the background: the guest's answer must not depend on whether a mail went
 * out, or how long it took. The access email is waited for, because the manager who added the guest is told what happened to
 * it, so the whole of that send, the service token and its one retry included, ends within 5 seconds. Unconfigured, and under
 * `NODE_ENV=test` unless a test injects a sender, every send is `skipped`.
 */

import { env } from "./env";
import { serviceTokens, type ServiceTokenProvider } from "./serviceToken";

/** One request of a send, and the whole of the access email's (plan § API contracts: "awaits notify-api with a 5 s deadline"). */
const SEND_TIMEOUT_MS = 5_000;

export type EmailOutcome = "sent" | "failed" | "skipped";

export interface SignInCodeEmail {
  readonly to: string;
  readonly code: string;
  readonly codeId: string;
  readonly validMinutes: number;
  /** The deployment's default: a code belongs to no desk. */
  readonly title: string;
}

export interface DeskAccessEmail {
  readonly to: string;
  /** The project's name. */
  readonly deskName: string;
  /** The desk's own title, else the default, as the desk has it when the email is sent. */
  readonly title: string;
  readonly deskId: string;
  readonly guestId: string;
  /** When the entry was added, or re-opened: each add is a mail of its own, a repeat of one add is not. */
  readonly addedAt: Date;
}

export interface EmailSender {
  /** Never throws, never rejects. */
  sendSignInCode(email: SignInCodeEmail): Promise<EmailOutcome>;
  /** Never throws, never rejects. */
  sendDeskAccess(email: DeskAccessEmail): Promise<EmailOutcome>;
}

export interface EmailSenderOptions {
  readonly baseUrl: string;
  readonly tokens: ServiceTokenProvider;
  readonly timeoutMs?: number;
}

export function createEmailSender(options: EmailSenderOptions): EmailSender {
  const timeoutMs = options.timeoutMs ?? SEND_TIMEOUT_MS;

  const post = (token: string, body: unknown, signal: AbortSignal): Promise<Response> =>
    globalThis.fetch(`${options.baseUrl}/system/emails`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal,
      // The request carries the service credential and, for a sign-in, a code: a redirect would replay both to another host.
      redirect: "error",
    });

  /** One send with its one retry. `deadline` bounds the whole of it; without one, each request has its own timeout. */
  const deliver = async (body: unknown, deadline?: AbortSignal): Promise<EmailOutcome> => {
    const attempt = (token: string): Promise<Response> => {
      // A token that came after the deadline sends nothing: the caller has already been told `failed`.
      deadline?.throwIfAborted();
      return post(token, body, deadline ?? AbortSignal.timeout(timeoutMs));
    };
    try {
      let token = await options.tokens.getToken();
      let res = await attempt(token);
      if (res.status === 401) {
        await res.body?.cancel().catch(() => {});
        options.tokens.invalidate(token);
        token = await options.tokens.getToken();
        res = await attempt(token);
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return "failed";
      }
      const { status } = (await res.json()) as { status?: unknown };
      return status === "sent" || status === "skipped" ? status : "failed";
    } catch {
      // The error is dropped whole: a runtime's message may carry the request.
      return "failed";
    }
  };

  /** `failed` at the deadline, whatever is still being waited for: the token provider takes no signal of ours. */
  const deliverInTime = async (body: unknown): Promise<EmailOutcome> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<EmailOutcome>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve("failed");
      }, timeoutMs);
    });
    try {
      return await Promise.race([deliver(body, controller.signal), late]);
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    sendSignInCode: ({ to, code, codeId, validMinutes, title }) =>
      deliver({ template: "desk_sign_in_code", to, data: { code, validMinutes, title }, idempotencyKey: `desk-code:${codeId}` }),
    sendDeskAccess: ({ to, deskName, title, deskId, guestId, addedAt }) =>
      deliverInTime({
        template: "desk_access",
        to,
        data: { deskName, title },
        idempotencyKey: `desk-access:${deskId}:${guestId}:${addedAt.getTime()}`,
      }),
  };
}

// ─── The wired instance ──────────────────────────────────────────────────────

/** `undefined`: ask the environment; otherwise what a test injected. */
let injected: EmailSender | null | undefined;

export function setEmailSenderForTests(sender: EmailSender | null): void {
  injected = sender;
}

export function resetEmailSenderForTests(): void {
  injected = undefined;
}

/** The sender the environment asks for, or `null` (every send is `skipped`). */
export function emailSenderFromEnv(
  settings: { readonly NODE_ENV: string; readonly NOTIFY_INTERNAL_URL?: string | undefined },
  tokens: ServiceTokenProvider | null,
): EmailSender | null {
  if (settings.NODE_ENV === "test" || !settings.NOTIFY_INTERNAL_URL || !tokens) return null;
  return createEmailSender({ baseUrl: settings.NOTIFY_INTERNAL_URL, tokens });
}

const current = (): EmailSender | null => (injected !== undefined ? injected : emailSenderFromEnv(env, serviceTokens));

const pending = new Set<Promise<void>>();

/** Sends in the background; a mail that did not go out is one log line with its status. */
export function sendSignInCodeInBackground(email: SignInCodeEmail): void {
  const sender = current();
  const work: Promise<void> = (sender ? sender.sendSignInCode(email) : Promise.resolve("skipped" as const))
    .then((status) => {
      if (status !== "sent") console.warn(`desk.sign_in_not_sent status=${status}`);
    })
    .catch(() => console.warn("desk.sign_in_not_sent status=failed"))
    .finally(() => void pending.delete(work));
  pending.add(work);
}

/** Sends the access email of an add and says how it went; a mail that did not go out is one log line with its status. */
export async function sendDeskAccess(email: DeskAccessEmail): Promise<EmailOutcome> {
  const sender = current();
  const status = sender ? await sender.sendDeskAccess(email) : "skipped";
  if (status !== "sent") console.warn(`desk.access_not_sent status=${status}`);
  return status;
}

/** Tests: resolves once every background send has ended. */
export async function settleDeskEmails(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending]);
}
