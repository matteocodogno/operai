---
id: 20261110
slug: activities
status: done
done: 2026-11-11
rigor: production
created: 2026-11-10
approved: 2026-11-10
depends-on: 017, 025
---

# Activities — one place for CRM and project activities and tasks

> **Origin.** Decided on 2026-11-10 while reviewing PR #7 (specs/20261103-projects): the CRM's activities
> and tasks (specs/20261101-crm US-4, US-6, US-8) and the project tasks of specs/20261103-project-collaboration US-1 are the same
> concept, an **activity**, and are kept in one place shared by both tools. This spec takes
> over specs/20261103-project-collaboration US-1 (project tasks); specs/20261103-project-collaboration keeps the discussion threads.

## Problem

The CRM already records activities and follow-up tasks, and the project module is about to
need tasks of its own (specs/20261103-project-collaboration). Built twice, the two would drift apart in rules, look and
behaviour, and a person who works on both a deal and a project would have two unrelated to-do
lists. When a deal is won and becomes a project, nothing tells the people involved which work
was pre-sales and which is delivery. The CRM's existing records must keep working exactly as
they do today while this changes.

## Domain language

- **activity** — something that happened or must happen about a client relationship or a
  project, recorded by an Operai user. Either **pre-sales** or **operational**.
- **pre-sales activity** — an activity about a CRM company (and optionally one of its contacts
  and deals): a note, call, meeting, email or task (specs/20261101-crm US-4).
- **operational activity** — an activity about a project (specs/20261103-projects). Only tasks.
- **task** — an activity someone must do, with one assignee and an optional due date, open
  until done (specs/20261101-crm AC-4.3).
- **My tasks** — the tasks assigned to the caller or in which the caller takes part
  (specs/20261101-crm AC-8.2).

## User stories

### US-1 The CRM keeps working as it does today
As a CRM user, I want every activity and task behaviour I rely on to stay the same, so that
moving activities to a shared place costs me nothing.

- AC-1.1 Given the change is deployed, when a CRM user uses activities and tasks, then every
  acceptance criterion of specs/20261101-crm US-4 (activities and tasks), US-6 (blocked tasks) and
  US-8 (participants) still holds, verified by the same scenarios as before the change,
  except the one narrowing accepted by the owner and recorded in Amendments 2026-11-11 (the
  context line of the unblocked-task notice when the completion comes from EstimAI).
- AC-1.2 Given a deal whose estimate was requested (specs/20261101-crm, specs/20261101-crm-notifications), when the estimate
  request succeeds, then the deal has an open estimate task assigned to the technical
  contact; when the estimate request fails at any step, then no estimate task is left behind.
- AC-1.3 Given an estimate task, when the estimate is closed in EstimAI, then the task is done;
  when it is reopened in EstimAI, then the task is open again (ADR 20261105-estimai-closes-the-estimate-crm-follows); a notice that is
  repeated or arrives out of order changes nothing.
- AC-1.4 Given a meeting linked to a deal (specs/20261104-meetings US-14), when it is linked, changed,
  relinked, unlinked or deleted in Meetings, then the deal's meeting activity is created,
  updated, moved or removed exactly as before. (Extended to company hosts and "Cancelled" by
  specs/20261126-meeting-scheduling AC-6.4, AC-6.5; Amendments 2026-11-26.)
- AC-1.5 Given the CRM pages (company, contact, deal, Tasks), when the activities cannot be
  reached, then the page still loads and shows that activities are unavailable, instead of
  failing as a whole.

### US-2 Existing CRM activities move without loss
As a CRM user, I want the activities and tasks recorded so far to be there after the change,
so that no history is lost.

- AC-2.1 Given the CRM activities, participants and "blocked by" links recorded before the
  change, when the move completes, then each one exists afterwards with the same author,
  type, text, dates, company, contact, deal, assignee, completion, participants and blockers,
  and the CRM shows the same lists as before.
- AC-2.2 Given the move has run once, when it runs again, then nothing is duplicated or
  changed.
- AC-2.3 Given the move, when it completes, then it reports how many activities, participants
  and blockers it found and moved, and any record it could not move with the reason; a move
  that cannot account for every record does not remove anything from the CRM.
- AC-2.4 Given an estimate task or a meeting activity that existed before the move, when it is
  moved, then AC-1.3 and AC-1.4 keep working for it.
- AC-2.5 Given the activities are being moved, when the move is under way, then recording and
  changing activities and tasks may be paused for a short, announced time; while paused, every
  CRM page still loads and says that activities are unavailable (AC-1.5), and no activity or
  task can be recorded or changed in the CRM or in Projects; every activity and task recorded
  before the pause is still there afterwards, unchanged, and recording and changing them works
  again once the move is complete and accounted for (AC-2.3).

### US-3 Project tasks
As a project manager, I want to list what is left to do on a project and who does it, so that
the team works from one list. (Takes over specs/20261103-project-collaboration US-1.)

- AC-3.1 A project task has a title (required), an optional due date and an optional
  assignee; when none is given it is assigned to its author, as in the CRM (owner,
  2026-11-10). An assignee chosen explicitly must be the project's project manager or a team
  member (specs/20261103-project-collaboration AC-1.1).
- AC-3.2 Creating, editing, reassigning and deleting a project task requires the
  manage-projects capability for the project's entity (specs/20261103-project-collaboration AC-1.2); without it the
  action is refused and nothing changes.
- AC-3.3 The assignee of a project task can mark it done or not done without the
  manage-projects capability (specs/20261103-project-collaboration AC-1.3).
- AC-3.4 The project page lists open tasks, earliest due first and no due date last, marks
  overdue ones, and can show done ones instead (specs/20261103-project-collaboration AC-1.4).
- AC-3.5 Every holder of the project module's access reads every project's tasks
  (specs/20261103-project-collaboration AC-3.1).
- AC-3.6 A project task can only be about a project; it is never a note, call, meeting or
  email — such a request is refused.
- AC-3.7 Given the assignee of an open project task leaves the project's team, or the project
  manager changes, then the task keeps its assignee and stays listed until someone who may
  edit it reassigns it; the project-manager-or-team rule applies only when a task is assigned
  (owner, 2026-11-10).
- AC-3.8 Given a project that is closed or cancelled, then its tasks stay readable and can
  still be marked done or not done (AC-3.3), but creating, editing, reassigning and deleting
  them is refused and nothing changes (owner, 2026-11-10).

### US-4 Project tasks blocked by other tasks
As a project manager, I want to record that a task can only start after others, so that
nobody acts too early and the person waiting knows when to go ahead.

- AC-4.1 A project task may be blocked by up to 10 other tasks of the same project, set by
  whoever may edit it (AC-3.2). A task cannot block itself, a choice that would make tasks
  wait on each other is refused, and deleting a task removes it as a blocker.
- AC-4.2 While any blocker is open the task shows as **Blocked**, lists what it waits on, and
  cannot be marked done (refused as blocked). Reopening a blocker blocks an open task again;
  a task already done stays done.
- AC-4.3 A pre-sales task and a project task never block each other.

### US-5 Colleagues who take part in a project task
As a project manager, I want to record which colleagues take part in a task, so that the
record says who is involved.

- AC-5.1 A project task may name up to 10 participants: Operai users with access to the
  project module, set by whoever may edit it (AC-3.2). The task keeps exactly one assignee.
- AC-5.2 The task shows its participants ("With …").

### US-6 Notifications for project tasks
As a project team member, I want to hear when a project task concerns me, so that I do not
have to check the list.

- AC-6.1 Given a project task is assigned to someone other than the person assigning it, then
  the assignee is notified in-app and by email, and the notification opens the project.
- AC-6.2 Given a colleague is added as a participant by someone else, then they are notified
  in-app only.
- AC-6.3 Given the last open blocker of a project task is done, then the task's assignee is
  notified in-app and by email, unless they completed it themselves.
- AC-6.4 Notification copy exists in English and Italian; a notification that cannot be sent
  never undoes or blocks the action it announces.

### US-7 My tasks in each tool
As someone who works on deals and projects, I want my tasks where I work, so that I do not
miss what is mine.

- AC-7.1 Given the CRM's Tasks list, then it shows pre-sales tasks only, never project tasks.
- AC-7.2 Given the project module's My tasks list, then it shows the caller's project tasks
  and the caller's pre-sales tasks together, in the same order as AC-3.4, and every pre-sales
  task carries a visible **Pre-sales** badge.
- AC-7.3 Given a pre-sales task in the project module's list, then the caller can mark it done
  or not done there under the CRM's rules (specs/20261101-crm AC-4.3, AC-6.2), and can open it in the
  CRM for anything else; no other change to it is possible from the project module.
- AC-7.6 (owner, 2026-11-17) Given a task about a deal, then the deal it is about links straight
  to the deal's page: in the CRM's Tasks and activity timelines (the deal's title) and in the
  project module's My tasks (a "Deal:" line under the company). The link is built from the deal's
  id; a deal whose title the CRM no longer returns is shown as unknown, still linked by id.
- AC-7.4 Given a caller who cannot read the CRM, then no pre-sales task appears in their
  project module list.
- AC-7.5 Given the CRM cannot be reached, then the project module's list still shows the
  caller's project tasks and says that pre-sales tasks could not be loaded.

### US-8 Who sees and changes an activity
As the owner of client and project data, I want activities to follow the access rules of the
tool they belong to, so that sharing the storage shares nothing else.

- AC-8.1 A pre-sales activity is read and changed only under the CRM's rules (specs/20261101-crm US-4,
  US-5); a project task only under the project module's rules (US-3).
- AC-8.2 Given the tool an activity belongs to cannot confirm the caller's access, then the
  read or change is refused and nothing changes (never allowed by default).
- AC-8.3 Given a caller with no access to an activity, then the answer is the same as for an
  activity that does not exist.
- AC-8.4 Given a CRM contact is erased (specs/20261101-crm), then no activity refers to it afterwards;
  if that cannot be ensured, the erasure is refused and the contact is unchanged.

### US-9 Who sees the details of a CRM activity (owner, 2026-11-20)
As a salesperson, I want to choose who sees what I write in an activity, so that a task or a
note can hold sensitive details without every CRM user reading them.

- AC-9.1 A pre-sales activity has a details visibility, chosen by its author when creating it
  and changed only by its author afterwards: **everyone** (every CRM user, the default and the
  value of every existing activity), **sales team** (CRM users who manage deals of at least one
  entity: today `sales` and `admin`, not `crm-technical`) or **only me** (the author and, for a
  task, its assignee; participants are not included). A project task has no such choice.
- AC-9.2 Given a caller who may not see an activity's details, then its type, subject, date,
  company, contact, deal, author, participants, assignee, due date, blockers and done state are
  shown as before, and its text, a task's description, images and attachments are not sent at
  all: the activity says its details are restricted. Downloading one of its files answers as for
  a file that does not exist.
- AC-9.3 No role reads restricted details: an administrator sees what the sales team sees, and
  an "only me" activity only its author and assignee.
- AC-9.4 Given the CRM cannot say whether the caller is in the sales team, then "sales team"
  details are not shown (fail closed); "everyone" and the caller's own are unaffected.
- AC-9.5 The subject is never restricted (it appears in lists, notices and blockers): the form
  says so next to the choice.

### US-10 A task in progress (owner, 2026-11-23)
As the person doing a task, I want to mark it in progress, so that others see it is being worked
on before it is done.

- AC-10.1 A task (pre-sales or operational) is **open**, **in progress** or **done**. Whoever may
  mark it done (US-1 for the CRM: any reader; AC-3.3 for a project: the assignee or a manager)
  may also start it (open → in progress) and stop it (in progress → open). Done is reached from
  open or from in progress; reopening a done task makes it open, never in progress.
- AC-10.2 A blocked task (waiting on an open or in-progress task, US-6/US-4) cannot be started,
  exactly as it cannot be marked done. An in-progress task still blocks the tasks waiting on it.
- AC-10.3 Starting an in-progress task or stopping an open one changes nothing; starting or
  stopping a done task is refused (409 `task_done`). Starting records who and when; the task
  shows "In progress" wherever it shows its state.
- AC-10.4 Task lists keep "Open" (open and in progress, the latter badged) and "Done", and gain
  "In progress" (only those). No notification is sent when a task is started or stopped.
- AC-10.5 (amended 2026-11-26) In Projects (a project's Tasks card and My tasks) the three filters are
  one board with the lanes Open (not started), In progress and Done, the same component in both
  places and the CRM pipeline's board (`@operai/ui/board`). A card shows the title, the project (My
  tasks) or the company and deal with a Pre-sales badge, the due date, the assignee and one badge
  only when the task needs attention (blocked, overdue); it holds no button. Opening a card shows
  the whole task in a side panel with every action the row had (start or stop, mark done or reopen,
  start a meeting, open in the CRM, record hours, edit, delete), each under the same rule as before.
  Dragging a card does the same writes: Open → In progress starts, In progress → Open stops, either
  → Done marks done, Done → Open reopens; Done → In progress is not offered, and a card the person
  may not move, or a blocked one, does not move. Done shows the tasks completed in the last 30 days,
  with a way to show the older ones (`GET /tasks?status=done&completedSince=`).

### US-11 A reminder the day before a task is due (owner, 2026-11-26)

As the person a task is assigned to, or someone taking part in it, I want an email the day
before it is due, so a deadline does not pass unnoticed.

- AC-11.1 A task with a due date that is not done sends, the day before its due date at 08:00
  Europe/Zurich, one notification with an email to its assignee and its participants (each once),
  in the CRM (pre-sales) and in Projects (operational) alike. A task created or re-dated after
  08:00 with a due date of tomorrow gets it at the next check that day (within 15 minutes).
- AC-11.2 One reminder per due date: changing the due date makes the new date get its own
  reminder; a task due today or earlier, or done, gets none; one completed or re-dated before the
  send gets none for the old date.
- AC-11.3 The reminder names the task, its due date and the tool it lives in (the CRM or Projects,
  with a link there), never its details (US-9) and not the company, deal or project: those names
  come only from asking the host as a person, and the reminder is sent by the service with no person
  behind it (ADR 20261110-activities-service-access-delegated-to-host). Sending is the service's own action: a reminder
  notify-api does not take is retried at the next check, and is never sent twice for the same
  date and person (ADR 20261118-assignment-reminders-in-process-scheduler-claimed-by-cas).

## Non-goals

- **Operational activities other than tasks** (notes, calls, meetings, emails on a project):
  project discussions are specs/20261103-project-collaboration's threads.
- **Turning a pre-sales activity into an operational one** or moving activities when a deal
  becomes a project (specs/20261103-projects-handoff hand-off may revisit).
- **Editing a pre-sales task from the project module** beyond done/not done (AC-7.3).
- **A suite-wide My tasks screen** outside the CRM and the project module.
- **Changing CRM activity rules or copy**: US-1 is a move, not a redesign (except as recorded
  in Amendments 2026-11-11).
- **Time tracking or effort** on any task. (Due-date reminders were a non-goal until 2026-11-26: see US-11.)
- **Deleting companies or deals** (the CRM does not delete them today); if it ever does, its
  activities must be handled by that future change.

## Constraints

Technical decisions taken by the user on 2026-11-10, recorded verbatim in substance:

- A new backend-only service, `activities-api` (Bun + Hono + Prisma, own database
  `activities`, EU region, port 8087), owns all activities; it has no frontend of its own.
- `crm-ui` and `projects-ui` call `activities-api` directly through `shell/session`; the CRM
  and the project module do not proxy it.
- `activities-api` delegates every access decision to the tool the activity belongs to, asked
  as the caller (ADR 20261104-meeting-host-contract-resolve-and-notices resolve pattern), and fails closed.
- Pre-sales activities keep the types note, call, meeting, email and task; operational
  activities are tasks only.
- Production holds few CRM activity records and very few users: a one-off, re-runnable import
  that keeps record identities, then the CRM's activity storage is removed
  (expand → copy → contract).
- crm-api stays the Meetings host and forwards meeting changes; notifications are sent by
  `activities-api` as its own service principal.
- The task row becomes a shared `@operai/ui` component and the CRM adopts it in this change
  (owner, 2026-11-10, design stage); the CRM's behaviour and copy stay as US-1 requires.
- Implemented on branch `feat/projects` (PR #7).

## Amendments

- 2026-11-10 (design stage, owner): AC-3.1 assignee optional with the author as default;
  AC-3.8 added (closed/cancelled projects); shared task row adopted by the CRM (Constraints).
- 2026-11-11 (drift fix, QE D5): AC-2.5 written. It records the owner's 2026-11-10 decision
  (a short announced pause in recording activities during the move is accepted), which Open
  questions, the plan, tasks, the runbook and ADR 20261110-activities-migration-write-pause already cited but the spec never
  stated. No new scope.
- 2026-11-11 (implementation drift, owner): accepted exception to US-1 / AC-1.1 and to the
  Non-goal "Changing CRM activity rules or copy". Before this spec, the `task_unblocked`
  notice (specs/20261101-crm AC-6.3) labelled each freed task with its own deal ("Deal: <its title>.").
  When the completion of an estimate task comes from EstimAI (the estimate is closed,
  ADR 20261105-estimai-closes-the-estimate-crm-follows, AC-1.3), the notice now labels a freed task with the completed task's deal if the
  freed task is on that same deal, and otherwise with its company ("Company: <name>."). It
  therefore differs from before only for a task blocked by an estimate task that sits on a
  different deal of the same company. Unaffected: completions made by a user in the CRM or in
  Projects, which keep the full labels, and every other notice and rule. This is a correction
  recorded after the fact, not new scope and not a new AC. See plan.md § System routes
  ("Completion `context`", "Known narrowing") and ADR 20261110-caller-chosen-ids-replace-cross-service-transactions (amendment 2026-11-11).
- 2026-11-20 (owner): US-9 added, details visibility of pre-sales activities. Owner decisions:
  only the details are hidden (the activity stays in every list); "sales team" = holders of
  `deal:manage` for any entity; "only me" includes a task's assignee; no administrator
  override. The CRM's resolve answer gains `salesTeam`; activities-api stores the choice and
  withholds the details. An exception to the Non-goal "Changing CRM activity rules or copy".
- 2026-11-23 (owner): US-10 added, a task in progress, in the CRM and in Projects. Owner
  decisions: started and stopped by whoever may mark it done, free transitions (open → done
  stays possible), a blocked task cannot be started, "Open" lists include in-progress tasks and
  a new "In progress" filter shows only those. A further exception to the same Non-goal.
- 2026-11-26 (owner): AC-10.5 added. The Projects task lists become one board (Open, In progress,
  Done) shared with the CRM pipeline as a library component; a compact card opens a side panel
  with the actions; Done shows the last 30 days with a way to the older ones. Owner decisions:
  compact card plus side panel, Done limited to 30 days, the board shipped in the library first.
- 2026-11-26 (owner): US-11 added, an email reminder the day before a task is due, removing
  "due-date reminders" from the Non-goals. Owner decisions: assignee and participants, CRM and
  Projects tasks alike, at 08:00 Europe/Zurich.
- 2026-11-26 (owner, matteo, decided 2026-11-25/26; specs/20261126-meeting-scheduling, Amends):
  a task shows the meetings scheduled from it (its origin-task meetings), in the CRM and in
  Projects: "Scheduled meeting: <date-time>", and "Cancelled" when the meeting is cancelled; the
  date-time is shown to every reader of the task, the meeting's title as a link to it only to
  those who can open the meeting (specs/20261126-meeting-scheduling AC-6.6, A1). One task may
  have several such meetings, each shown (AC-6.7); the line disappears when the meeting is
  deleted. The meeting's host is the task's parent, not the task. A further exception to the
  Non-goal "Changing CRM activity rules or copy", like the 2026-11-20 and 2026-11-23 entries.
  AC-1.4 is extended by specs/20261126-meeting-scheduling AC-6.4 and AC-6.5: the meeting
  activity is also created for a meeting whose host is a company (on that company, no deal),
  and a cancelled meeting's activity stays and shows "Cancelled".

## Open questions

- None. Resolved by the owner on 2026-11-10: a short pause in recording CRM activities during
  the import is accepted (AC-2.5); a project task keeps its assignee when they leave the team
  (AC-3.7).
