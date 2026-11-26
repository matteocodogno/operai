# 20261126 — The "scheduled meeting" line of a task is mirrored to activities-api by meetings-api's own outbox and carries no title; the title is read from meetings-api, by those who can open the meeting

**Date:** 2026-11-26  
**Status:** Proposed — specs/20261126-meeting-scheduling plan.md § Tasks and § Architecture (Rejected), ADR candidate C3; the owner accepts it.  
**Deciders:** The architect proposed it in the plan; the owner decides. Spec A1 (the date-time is visible to every reader of the task, the title only to those who can open the meeting) is the owner's.  
**Project:** Operai  
**Relates to:** [ADR 20261104-meeting-host-contract-resolve-and-notices](20261104-meeting-host-contract-resolve-and-notices.md) (the outbox pattern copied here), [ADR 20261110-caller-chosen-ids-replace-cross-service-transactions](20261110-caller-chosen-ids-replace-cross-service-transactions.md) (idempotent calls into activities-api), [ADR 20261110-activities-service-access-delegated-to-host](20261110-activities-service-access-delegated-to-host.md), [ADR 20261104-meetings-tool-shape-visibility-by-participation](20261104-meetings-tool-shape-visibility-by-participation.md) (who can open a meeting), [ADR 20261104-durable-job-runner-work-queued-state-derived](20261104-durable-job-runner-work-queued-state-derived.md)

---

## Context

A meeting planned from a CRM or project task shows on that task as "Scheduled meeting: <date-time>" (spec AC-6.6). Tasks are read, listed and
access-checked in activities-api; meetings are owned by meetings-api, and who may open one is decided there (creator, Operai participant,
host reader). A task is visible to many people who may not open the meeting, so the title (which can be confidential) must not travel with
the task (spec A1). The line must also follow the meeting: appear when it is scheduled, move when it moves, show as cancelled, and
disappear when the meeting is deleted, even when nobody is online to press a button.

## Decision

We decided that **meetings-api mirrors the line to activities-api through its own outbox and the line carries no title**, and that **the
title is fetched separately from meetings-api, only for meetings the caller can open**.

1. **A second outbox, same pattern as `host_notice`.** `task_meeting_notice` (`meetings-api/src/calendar/taskNotices.ts`) is written in the
   same transaction as the change by `recordTaskNotice(tx, meetingId, { event, plannedStart? })` and delivered by the `deliver_task_notice`
   job. It writes nothing for a meeting with no origin task. It has its own per-meeting counter `meeting.taskNoticeSeq`, independent of
   `hostNoticeSeq`. For `deleted` it is called before the meeting row goes (the seq is read from it); the outbox row and its job carry no
   foreign key and outlive the meeting.
2. **Credential and routes.** A service JWT (`sub="system:meetings-api"`, new scope `task-meetings.write`) calls activities-api
   `PUT /system/v1/task-meetings/{meetingId}` with `{ seq, taskId, plannedStart, cancelled }` (link, change, cancel) and
   `DELETE /system/v1/task-meetings/{meetingId}?seq=<n>` (delete). The body has **no title and no other field**.
3. **Until delivered for every event.** No creator is present to press "Try again" for a deletion or a deactivation, so every event is
   retried without limit (1 m, 5 m, 30 m, 2 h, then every 6 h), loudly. A 200 is always final: `{ applied: false }` (older seq, repeat,
   tombstoned, or task gone) settles the row too. Only a 422 (the body itself refused) stays with its last error code for an operator.
4. **activities-api applies by seq, with a tombstone.** `task_meeting_state` keeps `lastSeq`; a notice with `seq <= lastSeq` is ignored.
   A `DELETE` removes the line and leaves a tombstone **even when no `PUT` was ever seen**, and **any later `PUT` is refused whatever its
   seq**: a deleted meeting is never brought back. The line's task is **fixed by the first `PUT`**; an update keeps the original `taskId`.
   A task deleted meanwhile answers `applied: false`.
5. **Everyone who can read the task sees the date-time, only openers see the title.** Task payloads gain
   `scheduledMeetings: [{ meetingId, plannedStart, cancelled }]`. The UI line calls meetings-api `POST /meetings/lookup { ids <= 50 }`, which
   answers `{ id, title }` only for meetings the caller can open (the same rule as opening a meeting) and says nothing that distinguishes
   "not allowed" from "no such meeting". meetings-api down: the line shows the no-title form (the safe direction). The link is built from
   the ids that came back.

## Failure shape

**A secret following an index around.** When a summary of a record (here: a line on a task) is copied into another service for the sake of
convenient display, the copy is read by everyone allowed to read *that* service's record, which is a wider audience than the one allowed
to read the original. The mistake is copying the attribute whose audience is narrower than the carrier's. A quieter twin: a derived copy
that can only be told about the original's creation and not its removal, so it outlives what it describes (a late "create" resurrecting a
deleted line; an outbox row keeping a title after the deletion).

Mirror positions. **Write vs read:** the push (what activities-api stores) carries only what every reader of the task may see; the pull
(the title) is decided server-side per caller by the owner of the secret, never by the UI hiding a field it was sent. **Create vs delete:**
what is told on create must be tellable on delete without any record the deletion destroyed, and a delete must beat every later create
(tombstone, seq). **Inbound vs outbound:** a lookup answer that differs between "forbidden" and "absent" is an existence oracle. Recognise
the shape in any future "show X of record A on record B" feature: ask who can read B, who can read A, and whether the field travelling
is readable by the first group only.

## Rejected

- **activities-api carries the title and asks meetings-api as the caller on every task list** (the design's N9 as written): a three-service
  chain (activities-api, meetings-api, crm-api resolve) on every task list, coupling the availability of task lists to meetings and hosts.
  The property N9 wants (the title never reaches a reader who cannot open the meeting) is kept by the two-read shape instead.
- **The title in the pushed body, hidden by the UI.** Withholding by the front end is not withholding; A1 requires it server-side.
- **meetings-api reads or writes tasks itself, or the task stores the line from the UI.** activities-api owns tasks and their access; a
  second writer would duplicate that.
- **A host notice for the task line** (`linked`/`changed` to the host). Hosts are meeting-to-entity links with `manual` policies and a
  title; the task line needs until-delivered for everything and no title. Separate counter and outbox, same pattern.
- **A last-write-wins PUT without seq or tombstone.** A late retry would resurrect a deleted line.

## Consequences

**Positive:**
- A task reader without access to the meeting learns the date-time only (spec A1); the title never leaves meetings-api for them.
- The line follows the meeting through cancellation, deletion and deactivation with no one pressing a button.
- No task read depends on meetings-api being up.

**Negative / trade-offs:**
- Second outbox and counter, and one more service credential and scope (`task-meetings.write`; auth's `SERVICE_CLIENTS` and env-doctor
  gain it, T58).
- The line's title appears one extra request after the task renders; `lookup` is an additional disclosure route for the OWASP pass.
- The task of a line cannot be changed after the first `PUT`.

**Risks:**
- activities-api down for days accumulates retries (loud log, every 6 h).
- A line stuck on a 422 needs an operator.
- Test note: `resetWorld` does not clear `task_meeting_state`; tests clear it themselves.

---

*Specs: specs/20261126-meeting-scheduling (plan § Tasks; AC-6.6, AC-6.7, AC-10.2, A1). Proposed; review and amend before accepting.*
