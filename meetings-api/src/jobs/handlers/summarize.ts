/**
 * The `summarize` job (specs/20261104-meetings T94; plan.md § Summaries; ADR 20261104-durable-job-runner-work-queued-state-derived, ADR 20261104-ai-output-structured-validated-plain-text;
 * AC-7.5, AC-7.6, AC-7.9, AC-7.10).
 *
 * Builds the prompt from the summary's own TEMPLATE SNAPSHOT (not the live template: edits and
 * deletions never reach a summary, AC-7.5) and the CURRENT transcript of its meeting, asks the
 * model, validates the reply (`prompts/summary.ts`) and writes `ready` sections or `failed` + a
 * closed code. The request holds the transcript and the template and nothing else (AC-7.10).
 *
 * TWO GUARDS, kept apart:
 *   - the enqueue-time `attemptId` is THIS handler's guard on its target row: every write is
 *     `WHERE attemptId = <the job's> AND status = 'generating'`, so a Retry (new attemptId) or a
 *     summary deleted meanwhile makes a late result touch nothing;
 *   - the runner's own claim (job id + attempts) is re-checked inside `ctx.commit`, so a handler
 *     that stalled past its lease and was re-claimed elsewhere has its result discarded, not applied.
 * A discarded result notifies nobody.
 *
 * RETRIES. Invalid output (a validator rejection, or a reply that was not the forced tool call) is
 * retried ONCE inside the run and then fails the summary (`invalid_output`): an immediate second
 * sample, not a wait. A provider outage is the runner's to retry with backoff: the handler throws a
 * `TransientJobError` and the summary stays `generating` until the LAST attempt, which fails it
 * (`provider_unavailable`). A refusal (`provider_rejected`) can never succeed and fails at once. No
 * path stores partial text: a summary is `ready` with all its sections, or `failed` with none.
 *
 * POSSIBLY INCOMPLETE (AC-7.13). The job reads the transcript's gaps (AC-6.12) together with its segments, under the
 * same version-stable read, and writes them on the summary with its sections (`transcriptGaps`, a snapshot): the
 * service, never the model, adds the label, and an empty section reads "Not found in the transcript, which may be
 * incomplete" in place of "Not discussed". The model is not told where the gaps are. A regeneration is a new row
 * that goes through this job again, so it carries them too.
 *
 * ONE PUSH. Exactly one notification, to the author, after the terminal write: the meeting title and
 * the outcome, never the summary (AC-7.6, ADR 20261104-bilingual-system-notifications). It is best-effort and sent AFTER the commit.
 *
 * SPEAKER NAMES. A job has no caller token, so it cannot look an Operai participant's name up
 * (`auth` identities are fetched with the caller's own JWT, ADR 20260807-live-identity-resolution-by-id-fail-soft). The request that enqueued it
 * did have one, and stored every speaker's name in the snapshot (`template.speakerNames`, built by
 * `speakerNamesFor`). The job uses ONLY that map: a speaker it does not name is "Speaker n", and a
 * label edited after the request is not read.
 */

import { z } from "zod";
import { LanguageModelError, completeWithDocuments, languageModel, type LanguageModel } from "../../ai/languageModel";
import { loadMeetingContext } from "../../attachments/aiContext";
import { requireStorage, type Storage } from "../../lib/storage";
import { MAX_AGENDA_POINTS, MAX_SUMMARY_SECTIONS } from "../../templates/builtin";
import { buildSummaryRequest, validateSummaryOutput, type RenderedSection, type SummaryInput } from "../../ai/prompts/summary";
import type { PromptSegment } from "../../ai/prompts/transcript";
import { db as defaultDb } from "../../lib/db";
import type { Prisma, PrismaClient } from "../../lib/generated/prisma/client";
import { promptSegmentsOf, type SpeakerNames } from "../../meetings/promptSegments";
import { announce as defaultAnnounce, type NotifyEvent } from "../../lib/notify";
import { PermanentJobError, TransientJobError, type JobHandler } from "../runner";

/** The closed set of `summary.failureCode` values this job writes. */
export type SummaryFailureCode =
  | "provider_unavailable"
  | "provider_rejected"
  | "invalid_output"
  | "no_transcript"
  | "template_invalid"
  | "internal_error";

/** Not a user: the actor of a job, so the author (who asked) is still notified. */
export const SUMMARY_ACTOR = "system:meetings-api";

/** Invalid output gets this many samples in one run (the original and one retry). */
const OUTPUT_TRIES = 2;

const SnapshotSchema = z.object({
  source: z.enum(["builtin", "shared", "personal"]),
  templateId: z.string(),
  name: z.string(),
  sections: z.array(z.object({ heading: z.string(), instruction: z.string() })).min(1).max(MAX_SUMMARY_SECTIONS),
  generalInstructions: z.string().nullable(),
  // The agenda the summary follows ("By agenda", or "Follow the agenda"); absent when it does not.
  agenda: z.array(z.object({ title: z.string(), note: z.string().nullable() })).max(MAX_AGENDA_POINTS).optional(),
  // Resolved at enqueue time with the requester's token (see SPEAKER NAMES); absent on older snapshots.
  speakerNames: z.record(z.string(), z.string()).default({}),
});

export interface SummarizeDeps {
  readonly db: PrismaClient;
  readonly model: () => Promise<LanguageModel>;
  readonly announce: (event: NotifyEvent) => void;
  readonly now: () => Date;
  /** Where the meeting's attachments are read from (ADR 20261117-meeting-attachments-in-the-audio-bucket-forwarded-unparsed). */
  readonly storage: () => Storage;
}

/** The segments of a meeting as a prompt sees them. */
async function loadTranscript(
  db: PrismaClient,
  meetingId: string,
  isText: boolean,
  names: Readonly<SpeakerNames>,
): Promise<{ segments: PromptSegment[]; transcriptVersion: number; gaps: { startMs: number; endMs: number }[] }> {
  // Segment edits and the version bump are separate writes: read until the version holds still.
  for (let attempt = 0; ; attempt++) {
    const before = await db.meeting.findUnique({ where: { id: meetingId }, select: { transcriptVersion: true } });
    const rows = await db.transcriptSegment.findMany({ where: { meetingId }, orderBy: { ordinal: "asc" } });
    const gaps = await db.transcriptGap.findMany({ where: { meetingId, dismissedAt: null }, orderBy: { startMs: "asc" }, select: { startMs: true, endMs: true } });
    const after = await db.meeting.findUnique({ where: { id: meetingId }, select: { transcriptVersion: true } });
    if (!before || !after) return { segments: [], transcriptVersion: 0, gaps: [] };
    if (before.transcriptVersion !== after.transcriptVersion && attempt < 2) continue;

    const segments = promptSegmentsOf(rows, isText, names);
    return { segments, transcriptVersion: after.transcriptVersion, gaps };
  }
}

/**
 * The shape of a refused reply, in numbers only: how many sections it had against how many the template
 * asked for, and its longest body. Nothing the model wrote reaches the log (AC-4.10).
 */
export function replyShape(reply: unknown, expected: number): string {
  const sections = typeof reply === "object" && reply !== null ? (reply as { sections?: unknown }).sections : undefined;
  if (!Array.isArray(sections)) return `expected=${expected} sections=none`;
  const longest = sections.reduce<number>((max, entry) => {
    const body = typeof entry === "object" && entry !== null ? (entry as { body?: unknown }).body : undefined;
    return typeof body === "string" ? Math.max(max, body.length) : max;
  }, 0);
  return `expected=${expected} sections=${sections.length} longestBody=${longest}`;
}

export function createSummarizeHandler(overrides: Partial<SummarizeDeps> = {}): JobHandler {
  const deps: SummarizeDeps = { db: defaultDb, model: languageModel, announce: defaultAnnounce, now: () => new Date(), storage: requireStorage, ...overrides };

  return async (ctx) => {
    const summaryId = ctx.job.summaryId;
    const attemptId = ctx.attemptId;
    // A summarize job always names its summary and carries the token of the attempt that enqueued it.
    if (summaryId === null || attemptId === null) throw new PermanentJobError("malformed_job");
    const token: string = attemptId;

    const summary = await deps.db.summary.findUnique({
      where: { id: summaryId },
      include: { meeting: { select: { title: true, source: true } } },
    });
    // Gone, finished already (the job ran twice), or superseded by a Retry: nothing to do.
    if (!summary || summary.status !== "generating" || summary.attemptId !== attemptId) return;

    /** The terminal write under both guards, then the one push. A stale write is dropped silently. */
    async function finish(
      outcome:
        | { status: "ready"; sections: RenderedSection[]; transcriptVersion: number; gaps: { startMs: number; endMs: number }[] }
        | { status: "failed"; code: SummaryFailureCode },
    ): Promise<void> {
      const result = await ctx.commit(async (tx) => {
        const written = await tx.summary.updateMany({
          where: { id: summary!.id, attemptId: token, status: "generating" },
          data:
            outcome.status === "ready"
              ? {
                  status: "ready",
                  sections: outcome.sections as unknown as Prisma.InputJsonValue,
                  failureCode: null,
                  transcriptVersion: outcome.transcriptVersion,
                  // What the transcript was missing when this was written (AC-7.13); [] for a transcript with no gap.
                  transcriptGaps: outcome.gaps as unknown as Prisma.InputJsonValue,
                  readyAt: deps.now(),
                }
              : // A generating summary never holds sections, so there is nothing partial to clear.
                { status: "failed", failureCode: outcome.code },
        });
        return written.count;
      });
      if (!result.committed || result.value === 0) return;
      deps.announce({
        kind: outcome.status === "ready" ? "summary_done" : "summary_failed",
        meetingId: summary!.meetingId,
        meetingTitle: summary!.meeting.title,
        actorId: SUMMARY_ACTOR,
        recipientIds: [summary!.authorUserId],
      });
    }

    const template = SnapshotSchema.safeParse(summary.template);
    if (!template.success) return finish({ status: "failed", code: "template_invalid" });

    const { segments, transcriptVersion, gaps } = await loadTranscript(deps.db, summary.meetingId, summary.meeting.source === "text", template.data.speakerNames);
    if (segments.length === 0) return finish({ status: "failed", code: "no_transcript" });

    // Background the participants attached; best effort, never a reason to fail (attachments/aiContext.ts).
    const context = await loadMeetingContext({ db: deps.db, storage: deps.storage }, summary.meetingId, deps.now());
    const input: SummaryInput = { template: template.data, language: summary.language, segments, possiblyIncomplete: gaps.length > 0, context };
    const { request, schema } = buildSummaryRequest(input);
    const model = await deps.model();
    const lastAttempt = ctx.attempt >= ctx.job.maxAttempts;

    for (let sample = 1; sample <= OUTPUT_TRIES; sample++) {
      try {
        const reply = await completeWithDocuments(model, request, schema, ctx.signal);
        const checked = validateSummaryOutput(reply, input);
        if (checked.ok) return finish({ status: "ready", sections: checked.value, transcriptVersion, gaps });
        // A rejected reply is sampled again, once. Its reason is logged as the closed code plus counts and lengths
        // (never the model's words): without it a summary that fails twice cannot be diagnosed (2026-12-04).
        console.warn(`[summaries] invalid_output id=${summary.id} sample=${sample} reason=${checked.reason} ${replyShape(reply, input.template.sections.length)}`);
      } catch (error) {
        if (error instanceof LanguageModelError) {
          if (error.code === "invalid_output") continue;
          // An outage is the runner's to retry with backoff, until the last attempt.
          if (error.transient && !lastAttempt) throw new TransientJobError(error.code);
          return finish({ status: "failed", code: error.code });
        }
        // Anything else is a bug or a database fault: let the runner retry, and fail the summary only when it stops retrying.
        if (!lastAttempt) throw error;
        return finish({ status: "failed", code: "internal_error" });
      }
    }
    return finish({ status: "failed", code: "invalid_output" });
  };
}

/** The handler the runner is wired with (`jobs/handlers/index.ts`): the real model, database and notifier. */
export const summarize: JobHandler = createSummarizeHandler();
