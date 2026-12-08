# @operai/meetings-ui

## 0.5.0

### Minor Changes

- 3b4fc8d: Scheduling groundwork for meetings: the API client and wire types for the calendar routes (preflight, schedule, add to calendar, change, cancel, schedule state, invitee candidates, events, availability), the English and Italian copy of the Schedule and Calendar pages, the Cancelled status, the invitee answers and the Scheduled badge.

### Patch Changes

- 9b9fd5b: Menu: the open list is placed in window coordinates (fixed, kept inside the window, above the trigger when it does not fit below), so a scrolling page no longer clips it and the sidebar no longer covers it; a new `triggerVariant="icon"` draws the trigger as a small secondary icon button, and the `more` icon's dots are solid and larger. The meeting summary's "More actions" uses it. The shell ships the library, so it carries the fix to every app.

## 0.4.1

### Patch Changes

- be4075e: A screen shared without system audio says so (and how to include it), instead of "no longer recorded".
- 769c97b: While recording, "Share computer audio" adds the computer's audio back to the same recording when the share had none or ended; the recorder widget no longer stretches across the window.

## 0.4.0

### Minor Changes

- 1071511: A meeting can be started from a project or a project task: Projects is a meeting host (a project's Meetings card, "Start a meeting" on a task, linked to the task's project with its title), and the creator may let the project's team read it.
- 38ad9f3: Recording an online meeting now shares the computer's audio: the picker opens on the entire screen with "Share system audio", so a meeting in any app is recorded; a tab with its audio stays a fallback.

## 0.3.0

### Minor Changes

- 526fdfe: Meetings: attach files (agenda, slides, notes, documents) and links to a meeting. PDF, images and text give the AI context for the transcription, summaries and questions; Office files are kept for people only; links are never opened. Files are deleted 29 days after upload, like the audio, and deleting the recording keeps them.
- b2b93b1: Meetings: "Suggest with AI" in Edit details proposes a title from the transcript (and the agenda), so a meeting no longer has to stay "Call with <name>". The suggestion fills the title field and is saved only with Save.

## 0.2.1

### Patch Changes

- 0d8b9df: meetings-ui pins `@module-federation/vite` to 1.23.9 like every other federated app, so the suite
  loads one Module Federation runtime and one React.
- 66ef8fa: The design system `@operai/ui` is compiled once, by the shell, and shared with every remote as a Module Federation singleton: remotes declare it with `import: false` and no longer bundle it (ADR 20261114-operai-ui-shared-singleton-provided-by-the-shell). The rich-text entry is still compiled by crm-ui, meetings-ui and projects-ui.

## 0.2.0

### Minor Changes

- 04e83a0: Personal meeting folders: each person can create folders, file each meeting they see in one of them, and filter the meetings list by folder (or by "Not in a folder"). Folders are private to their owner (ADR 20261113-personal-meeting-folders).
- 49aa7ec: Meetings get an agenda: an ordered list of points (a title and an optional note, up to 30) that the creator and the Operai participants with Meetings access write, reorder and tick as covered, also from the recorder widget during a recording; everyone who can open the meeting reads it. A summary can follow it: the new built-in template "By agenda" has one section per point plus "Other topics", and any other template can "Follow the agenda". The agenda is quoted data to the AI, never instructions, and a summary keeps the agenda it was made from.
- 6f49453: A possible gap in a transcript is now marked only when at least 60 seconds of sound have no words (was 20), and the creator can mark a range "No speech here" after listening to it: the warning disappears from the transcript, and summaries and answers stop saying the transcript may be incomplete because of it.
- 4e06a46: Personal meeting notes: everyone who can open a meeting has their own notes on it, private to them (not the meeting's creator, not the AI, not the logs), written in a WYSIWYG editor (bold, italic, a heading, bulleted, numbered and check lists) and saved by themselves a moment after typing stops, when leaving the editor or the page; a save from a stale tab asks to reload instead of overwriting. The design system gains `RichTextEditor` in its own entry, `@operai/ui/rich-text` (TipTap, installed only by the apps that use it), and six formatting icons.
- 9c654a8: Transcript speakers are easier to sort out when the transcription found more voices than people: labels assigned to the same participant (or renamed alike) show as one chip, "from N labels"; a chip shows only that person's lines, for everyone who can read the transcript; Listen plays the person's longest line and stops at its end, to recognise the voice; renaming a merged chip renames every label in it.
- c30a110: Add Meetings (specs/20261104-meetings, ADR 20261104-meetings-tool-shape-visibility-by-participation to ADR 20261104-default-employee-grant-meetings-access): record, transcribe, summarise and question meetings from anywhere in Operai. New services `meetings-api` and `meetings-ui`.
  - **Capture:** record in the browser (microphone, plus the audio of a shared tab where the browser allows it), upload a recording, or paste text. The person who records attests consent, and that attestation is stored on the meeting.
  - **Transcripts and summaries:** meetings are transcribed in Italian or English, summarised from shared or personal templates, and can be questioned one at a time, with answers citing transcript passages. Questions and answers are private to the asker. Audio is kept for 30 days; transcripts and summaries live until the meeting is deleted. AI providers run in the EU with zero retention.
  - **Visibility:** a meeting is visible to its creator and its Operai participants. The creator can optionally open it to everyone who can open the host record. A meeting whose creator is deactivated is frozen, not orphaned.
  - **auth:** new `meetings` catalog (`meetings:access`, `template:manage`, `meeting:erase`). `employee` now holds `meetings:access` by default, the first default grant on that role, and `admin` holds the other two. `meetings:access` also opens the user directory for the participant picker (ADR 20261104-user-directory-gate-meetings-access). New service client `meetings-api` and scope `host-notices.send`.
  - **shell:** the gated tool at `/meetings` and the ungated "My meetings" page at `/my-meetings`, so a participant without tool access can still read what was captured about them. Adds the host-extension seam that lets another remote embed a Meetings panel, and the meetings-api origin for the session.
  - **Operators:** `meetings-api` needs its own database, an EU bucket for audio and the env contract in `tools/env-doctor`.
- c30a110: Meetings no longer trusts a transcript to be complete, and says so when it may not be (specs/20261104-meetings A7, plan amendment 2). Long recordings are transcribed in overlapping parts that are stitched back together; each part is checked for completeness (gaps, early end), and a part with probable gaps marks the transcript possibly incomplete, with the gaps shown where they are. A part is not retried: the provider returns the same result for the same audio (specs/20261104-meetings A8). Speaker labels from different parts are joined by text only, never by audio, and a "Separate by part" action splits a joined speaker back into one per part (names are copied across). Summaries and answers written from a possibly incomplete transcript carry a service-written caveat that the model cannot drop or alter. Claude on Vertex now runs with one unforced tool, and the evals gain channels for completeness and caveats.
  - **meetings-api:** the transcript endpoint returns part ends, segment parts, gaps, the default speaker index and the possibly-incomplete notice; new `POST transcript/speakers/:key/separate`; a summary keeps a snapshot of the gaps it was written with.
  - **meetings-ui:** shows the possibly-incomplete notice and the caveats on summaries and answers, and offers "Separate by part" on joined speakers.
- 47ef6e2: While a meeting is being recorded you can move anywhere in Operai: a recorder widget stays visible above every page, with the elapsed time, live sound levels for the voice coming in (microphone) and going out (shared tab), Pause, Resume, Stop and a way back to the meeting. Drag it, or move it with the arrow keys, around the edge of the window. Leaving the meeting no longer asks for confirmation; closing or reloading the tab still does. New library component `FloatingPanel`.

### Patch Changes

- 628a8ff: Ask the meeting: the question box empties as soon as you send (the question already shows in the conversation while it is answered); if the question is not accepted (a rate limit, a refusal, an outage) it is put back in the box.
- c30a110: Banner takes a `live` option (`assertive`, `polite` or `off`) so a warning that is not time-critical is no longer announced as an alert; the defaults are unchanged. In Meetings, the "transcript may be incomplete" notice and the refused-upload warning keep their look but are no longer alerts.
- c30a110: Dependency security update for meetings-ui, aligned with the other frontends. better-auth moves to 1.7.18, vitest to 4 (clears the critical tinypool advisories) and the router is pinned to the version the shell ships, so the federated singleton matches.
- 039ba3f: Lists no longer blank to a loading skeleton when you come back to them or when they reload after a change: they show what was last loaded at once and refresh it in the background (Meetings list, templates and folders; CRM companies, contacts, pipeline and tasks; Projects list and My tasks). Kept in memory only, for the open tab.
- 0b4c9b9: Meeting folders can be renamed and deleted from a "Manage folders" dialog that lists them all, without first choosing the folder in the filter.
- f92d442: Summaries and answers show the lists the model writes as real bulleted or numbered lists, with clearer section headings and spacing; everything stays plain text.
- c30a110: Meetings moves its AI providers to Google Cloud, EU only (specs/20261104-meetings amendment 2026-11-05, ADR 20261105-meetings-ai-providers-google-cloud-eu). Transcription is Cloud Speech-to-Text v2 Chirp 3 batch through a transient EU bucket, and summaries and Q&A are Claude on Vertex AI in the EU, replacing Azure Speech and Bedrock. Transcripts now keep their parts (with per-part speakers) and the transcript endpoint returns them. The consent notice moves to version 2026-11-05 and discloses transcript retention. Deleting a meeting or its recording also empties the transient transcription prefix first.
  - **Operators:** meetings-api needs the Google project, location and a Workload Identity Federation credential file, plus the transient bucket (`infra/meetings-gcs-transient-policy.sh --check`). It refuses to start when a startup check fails (wrong region, bucket lifecycle, soft delete, retention or caching settings). The Azure and Bedrock variables are gone; `tools/env-doctor` (not a versioned package) carries the new contract.
  - **meetings-ui:** shows transcript parts and the updated consent text.
- 25cf4f0: The meeting's Summaries, Transcript and Ask tabs are laid out as cards under a ruled tab bar, instead of bare content pressed against the tabs. The transcript has one tools card (audio, search, copy, download at the field's height) and one card for the text, with speakers as a labelled row, times in a fixed column and a speaker's name shown once per run of lines (still read out on every line). Ask keeps the conversation and the question box in one card, with questions shown on the right and answers on the left.
- f2b4a66: A template's general instructions are shown in their own full-width card instead of a narrow column of the Details card.
- a1c2b2c: The person picker's list closes when focus leaves the field, instead of staying open over the fields below it (only Escape, Tab or a choice closed it). A click inside the open list, on its scrollbar or its empty line, no longer counts as leaving the field.
- c4ba4c3: Pages use more of a wide screen: the default tool column grows from 64rem to 80rem and the wide one (the CRM pipeline) fills the width beside the sidebar; single forms stay at 40rem.
