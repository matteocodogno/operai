/**
 * The recording notice and the calendar event description
 * (specs/20261126-meeting-scheduling AC-3.1, AC-3.2, AC-3.3; open question O1).
 *
 * The notice is the owner's approved wording (O1), one constant per language, the same for every
 * meeting. `GET /calendar/v1/preflight` (T21) and the description builder both read these constants,
 * so the text a user is shown and the text an invitee receives can never diverge.
 *
 * The description is `notice + "\n\n" + link` and NOTHING else: `describe` takes the language and
 * the meeting id only, so there is no way to leak a host name, deal value, agenda or note into the
 * invitation (AC-3.3). Do not add a parameter that carries meeting content.
 */

export type NoticeLanguage = "en" | "it";

export const RECORDING_NOTICE_IT = "Questo incontro potrà essere registrato e trascritto da WellD per la presa di note.";
export const RECORDING_NOTICE_EN = "This meeting may be recorded and transcribed by WellD for note-taking.";

export const recordingNotice: Readonly<Record<NoticeLanguage, string>> = Object.freeze({
  en: RECORDING_NOTICE_EN,
  it: RECORDING_NOTICE_IT,
});

/** Used when `SUITE_PUBLIC_URL` is unset; T5's env validation owns the production value. */
export const DEFAULT_SUITE_PUBLIC_URL = "https://operai.welld.io";

const suiteBaseUrl = (override?: string): string => {
  const raw = (override ?? process.env.SUITE_PUBLIC_URL ?? "").trim();
  return (raw === "" ? DEFAULT_SUITE_PUBLIC_URL : raw).replace(/\/+$/, "");
};

/** The link to a meeting in the suite: `<SUITE_PUBLIC_URL>/my-meetings/m/<id>`. */
export const meetingLink = (meetingId: string, suitePublicUrl?: string): string =>
  `${suiteBaseUrl(suitePublicUrl)}/my-meetings/m/${encodeURIComponent(meetingId)}`;

export interface DescribeInput {
  readonly language: NoticeLanguage;
  readonly meetingId: string;
  /** Test seam; production reads `SUITE_PUBLIC_URL`. */
  readonly suitePublicUrl?: string;
}

/** The event description: the notice in the meeting's language, a blank line, the link. Nothing else. */
export const describe = ({ language, meetingId, suitePublicUrl }: DescribeInput): string =>
  `${recordingNotice[language]}\n\n${meetingLink(meetingId, suitePublicUrl)}`;
