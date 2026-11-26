/**
 * The text of every meetings notification, English and Italian (specs/20261104-meetings
 * AC-12.1, AC-12.2, AC-12.5; ADR 20261104-bilingual-system-notifications). notify-api has no per-user language, so
 * the service sends BOTH: `title`/`body` in English and `it: { title, body }`,
 * and notify-ui / the shell's ToastHost pick one from `<html lang>`.
 *
 * What a notification may carry: the meeting title and the outcome, plus (for an
 * added participant) the fixed sentence that the meeting was recorded or
 * transcribed with AI. NEVER transcript, summary or answer text: a function here
 * takes the meeting title and nothing else, so there is no way to pass content.
 *
 * The two reminder kinds (specs/20261126-meeting-scheduling design S8, AC-9.1 to AC-9.4) carry the meeting title in
 * the TITLE only; their bodies are fixed sentences that say nothing of the meeting. The title is clipped to leave
 * room for the call to action: the meeting title is cut, never the sentence after it.
 *
 * Adding a kind means adding it to `NOTIFICATION_KINDS` AND to both languages:
 * the `Record` types make a missing one a compile error, and the parity test a
 * failing test.
 */

export const NOTIFICATION_KINDS = [
  "participant_added",
  "transcription_done",
  "transcription_failed",
  "upload_refused",
  "summary_done",
  "summary_failed",
  "meeting_starting",
  "meeting_not_recorded",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export type NotificationLanguage = "en" | "it";
export type NotificationSeverity = "info" | "success" | "warning";

/** notify-api's limits on `POST /system/notifications` (plan.md § auth / notify-api additions). */
export const MAX_TITLE = 200;
export const MAX_BODY = 2000;

interface Copy {
  readonly title: (meetingTitle: string) => string;
  readonly body: (meetingTitle: string) => string;
}

/** Cuts to `max` UTF-16 units (notify-api's unit) ending in an ellipsis, never inside a surrogate pair. */
export const clip = (text: string, max: number): string => {
  if (text.length <= max) return text;
  let cut = text.slice(0, max - 1);
  // A high surrogate left at the end is half an emoji: drop it.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut}…`;
};

/** The longest meeting title that is inserted into the sentences (the clip that keeps the rest of a sentence whole). */
const MAX_INSERTED_TITLE = 120;

export const catalog: Record<NotificationLanguage, Record<NotificationKind, Copy>> = {
  en: {
    participant_added: {
      title: (t) => `You were added to a meeting: ${t}`,
      body: (t) =>
        `You were added as a participant of "${t}". The meeting was recorded or transcribed with AI. Open it to read the transcript and summaries.`,
    },
    transcription_done: {
      title: (t) => `Transcript ready: ${t}`,
      body: (t) => `The transcript of "${t}" is ready.`,
    },
    transcription_failed: {
      title: (t) => `Transcription failed: ${t}`,
      body: (t) => `The transcript of "${t}" could not be produced. Open the meeting to try again.`,
    },
    upload_refused: {
      title: (t) => `File refused: ${t}`,
      body: (t) => `The file uploaded for "${t}" is longer than 3 hours and was removed. Open the meeting to upload a shorter file.`,
    },
    summary_done: {
      title: (t) => `Summary ready: ${t}`,
      body: (t) => `Your summary of "${t}" is ready.`,
    },
    summary_failed: {
      title: (t) => `Summary failed: ${t}`,
      body: (t) => `Your summary of "${t}" could not be generated. Open the meeting to try again.`,
    },
    meeting_starting: {
      title: (t) => `${t} starts now — start the recording`,
      body: () => "Open the meeting to start recording.",
    },
    meeting_not_recorded: {
      title: (t) => `${t} was not recorded — upload a file or type the notes`,
      body: () => "Nothing was captured. Open the meeting to upload a file or type the notes.",
    },
  },
  it: {
    participant_added: {
      title: (t) => `Sei stato aggiunto a una riunione: ${t}`,
      body: (t) =>
        `Sei stato aggiunto come partecipante a "${t}". La riunione è stata registrata o trascritta con l'IA. Aprila per leggere la trascrizione e i riassunti.`,
    },
    transcription_done: {
      title: (t) => `Trascrizione pronta: ${t}`,
      body: (t) => `La trascrizione di "${t}" è pronta.`,
    },
    transcription_failed: {
      title: (t) => `Trascrizione non riuscita: ${t}`,
      body: (t) => `Non è stato possibile produrre la trascrizione di "${t}". Apri la riunione per riprovare.`,
    },
    upload_refused: {
      title: (t) => `File rifiutato: ${t}`,
      body: (t) => `Il file caricato per "${t}" dura più di 3 ore ed è stato rimosso. Apri la riunione per caricarne uno più corto.`,
    },
    summary_done: {
      title: (t) => `Riassunto pronto: ${t}`,
      body: (t) => `Il tuo riassunto di "${t}" è pronto.`,
    },
    summary_failed: {
      title: (t) => `Riassunto non riuscito: ${t}`,
      body: (t) => `Non è stato possibile generare il tuo riassunto di "${t}". Apri la riunione per riprovare.`,
    },
    meeting_starting: {
      title: (t) => `${t} inizia ora — avvia la registrazione`,
      body: () => "Apri la riunione per avviare la registrazione.",
    },
    meeting_not_recorded: {
      title: (t) => `${t} non è stata registrata — carica un file o scrivi gli appunti`,
      body: () => "Non è stato acquisito nulla. Apri la riunione per caricare un file o scrivere gli appunti.",
    },
  },
};

const SEVERITY: Record<NotificationKind, NotificationSeverity> = {
  participant_added: "info",
  transcription_done: "success",
  transcription_failed: "warning",
  upload_refused: "warning",
  summary_done: "success",
  summary_failed: "warning",
  meeting_starting: "info",
  meeting_not_recorded: "warning",
};

export interface RenderedNotification {
  readonly severity: NotificationSeverity;
  readonly title: string;
  readonly body: string;
  readonly it: { readonly title: string; readonly body: string };
}

/**
 * Renders `field` with the meeting title clipped to the room the fixed words leave inside `max`, so a long title
 * loses its own tail and the call to action around it is never cut (design S8; the whole-string clip stays as the
 * final guard for a fixed text that is itself too long).
 */
function fit(field: (meetingTitle: string) => string, meetingTitle: string, max: number): string {
  const room = Math.max(1, max - field("").length);
  return clip(field(clip(meetingTitle, Math.min(MAX_INSERTED_TITLE, room))), max);
}

/**
 * The meeting title is user-entered (≤ 200 characters), so it is clipped inside the
 * surrounding sentence to keep the result inside notify-api's limits.
 */
export function renderNotification(kind: NotificationKind, meetingTitle: string): RenderedNotification {
  const en = catalog.en[kind];
  const it = catalog.it[kind];
  return {
    severity: SEVERITY[kind],
    title: fit(en.title, meetingTitle, MAX_TITLE),
    body: fit(en.body, meetingTitle, MAX_BODY),
    it: {
      title: fit(it.title, meetingTitle, MAX_TITLE),
      body: fit(it.body, meetingTitle, MAX_BODY),
    },
  };
}
