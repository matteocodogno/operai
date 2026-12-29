# Operai

Internal toolsuite by **wellD** (wellD.ch) for AI-assisted software consulting and
back-office workflows. Eleven tools ship today, composed into one suite by a
Module Federation shell (ADR 20260709-suite-frontend-module-federation):

| Tool | Route | What it does |
|---|---|---|
| **EstimAI** | `/estimai` | Software effort estimation — PERT + AI productivity modelling (tool #1) |
| **Refund** (Rimborsi) | `/refund` | Expense reimbursement — requests, review/decision, monthly batch payout |
| **Admin** | `/admin` | Roles, departments, teams, users, permissions, invitations, mileage rates (teams: named groups of users that grant nothing, attached to projects in Projects; specs/20261126-teams) |
| **Inventory** | `/inventory` | Hardware register — assets, assignment to employees (confirmed by the employee), depreciation ledger, fiscal-year close, invoice files (specs/20261006-hardware-inventory) |
| **CRM** | `/crm` | Companies, contacts, deals through a stage pipeline, activities and follow-up tasks; a deal's page shows its hours in an Hours card (specs/20261101-crm, ADR 20261101-crm-tool-shape-and-authorization; specs/20261112-project-hours) |
| **Meetings** | `/meetings` | Record (browser), upload or paste a meeting; EU transcription, summaries from editable templates and cited Q&A; files and links attached as AI context; linkable to a host record such as a CRM deal, company or project; audio and attached files kept 29 days; calendar scheduling (behind `MEETINGS_CALENDAR`, off by default): schedule a meeting as a Google Calendar event made as the caller, follow changes made in Google, availability of colleagues, a Calendar page, reminders, a scheduled-meeting line on CRM and project tasks (specs/20261104-meetings, ADR 20261104-meetings-tool-shape-visibility-by-participation–0068; specs/20261126-meeting-scheduling, ADR 20261126-calendar-events-are-made-as-the-caller-… to 20261126-google-first-…) |
| **Projects** | `/projects` | The delivery work wellD runs — projects (type, state, project manager, team), their terms (per-type delivery terms) and, for a project made from a won deal, its purchase order (Bexio order id, referent, ops-manager); a project's team is its project manager, listed members and attached Admin teams, read live from auth; no money; a project's page shows its hours set against what its terms sold, in its Hours card; a project with a client company may have a **service desk**, a Desk card on its page: the list of client email addresses (guests) let in, a default assignee, and **tickets** among the project's tasks (specs/20261221-service-desk). Guests reach their desks outside Operai, in the **portal** `desk-portal`, signing in with an emailed code to open and follow tickets (specs/20261221-service-desk-portal; no webhook yet) (specs/20261126-teams, specs/20261103-projects, 022, ADR 20261103-projects-tool-shape-and-authorization/0080/0093/0094; specs/20261112-project-hours) |
| **Letterheads** | `/letterheads` | The letterheads and document layout of the suite, served by the Rust `letterhead-api` (specs/20261116-letterhead-service) |
| **Accounting** | `/accounting` | The accounting reference data of each legal entity — ledger accounts, VAT codes and monthly average exchange rates — that other modules (Refund first) read live; reached through the derived `accounting` app of `/authz/me`, never an `access` permission (specs/20261119-accounting, ADR 20261119-accounting-reference-data-belongs-to-accounting-api-…) |
| **Hours** | `/hours` | Time tracking — every employee records the hours spent on a project, a deal, a meeting or other work (a duration on a day, never a time of day) and reads their own, as a table (a week or a month) or a list; holders of `time-entry:read-all` also see everyone's, with totals and an XLSX export; the Projects and CRM pages and task rows offer Record hours in place; ungated, so **not** a `TOOLS` entry; the admin lists (categories, work types) are its Settings tab, `/hours/settings`, for holders of `time-list:manage`; a meeting's hours are recorded **automatically** for its creator and Operai participants and marked **From meeting** while the entry is recorded on a meeting; a project's page and a deal's page carry one **Hours** card with the record's total hours (every person's, its linked meetings' included) and a closed breakdown, and a project's page sets its hours against what its terms sold (specs/20261112-time-tracking, ADR 20261112-hours-api-time-entries-own-service-hours-catalog to 20261112-hours-ui-ungated-remote; specs/20261112-meeting-hours, ADR 20261124-meeting-hours-facts-pushed-by-their-owner-… and 20261124-a-system-written-time-entry-follows-its-source-fact-only-…; specs/20261112-project-hours, ADR 20261126-a-record-hours-summary-is-authorised-by-the-records-owner-… and 20261126-a-figure-set-against-another-owners-figure-…) |
| **Postforge** | `/social` | The social accounts of wellD's brands and how their posts perform — brands, Instagram accounts connected through Instagram's own sign-in by a holder of `account:manage`, an hourly sync of each account's insights, and a Metrics page (period, filter, key figures, a chart and a detail panel per post, thumbnails served from its own EU bucket); the Instagram token is stored encrypted and never shown; gated by `social:access` (`content:manage` is spec B's, the editorial calendar) (specs/20261222-postforge, the five 20261222 ADRs)  |

Those ten (every row but Hours) are the entries in `shell/src/lib/tools.ts` — access-gated remotes. The service desk's `desk-portal` is a standalone app for people outside wellD: not a remote, not in the shell and **not** a `TOOLS` entry. The
notification center (`notify-ui`) is a further remote but **not** a `TOOLS` entry: it mounts at
the shell-owned `/notify` route, reached from the header bell (ADR 20260713-notification-center-standalone-service-shell-seam). `inventory-ui` also
exposes a second, UNGATED entry, `./MyDevices`, mounted at the shell-owned `/devices` route
(any signed-in user sees their own devices; ADR 20261006-ungated-second-federated-entry-of-a-gated-remote). `meetings-ui` did the same with
`./MyMeetings` at `/my-meetings` until 2026-12-18, when the owner retired it: `/my-meetings/<rest>` now only redirects to
`/meetings/<rest>` and every meeting link is `/meetings/m/<id>` (ADR 20261104-meetings-tool-shape-visibility-by-participation, amendment). It exposes a coarse `./HostMeetings` panel that a host app (the CRM deal page and, since 2026-11-23, the Projects project page)
embeds through the shell's `HostExtension` seam with a timeout and an error boundary (ADR 20261104-host-extension-federated-panel-through-the-shell). It also exposes
`./RecorderDock`, the recorder widget the shell shows in its floating slot while a recording runs and the person
is elsewhere in Operai (ADR 20261110-shell-floating-slot-for-remote-widgets). `hours-ui` is a remote with **no gated half at all**: recording and reading your
own hours is not a tool grant (AC-5.1), so the shell mounts its one routed entry, `./App`, at the ungated splat route
`/hours/$` (a child of `shellRoute`, no `beforeLoad`), reached from the user menu's **My hours** link and never from
the sidebar (ADR 20261112-hours-ui-ungated-remote). Its second tab, Everyone's hours (`/hours/all`), is for holders of `time-entry:read-all`;
its third tab, Settings (`/hours/settings`), holds the admin lists (categories, work types) for holders of `time-list:manage`.
My hours is a **table view** or a List (a `Table | List` switch), and opens on the table: one Monday-to-Sunday week or one calendar month
(a `Period` switch, `Week | Month`), a row per project, deal, meeting or kind of other work, a column per day, Previous / This week or month /
Next and a date field that shows the week or month holding the day picked. `/hours` is the current week, `?week=<day>` another,
`?view=month[&month=YYYY-MM]` a month and `?view=list` the List (the old `?view=week` is still read). A filled cell opens its
entries; an empty cell offers nothing. An entry Operai recorded from a meeting (`origin: "meeting"`, an **automatic entry**) counts in every
cell and total like any other and wears a **From meeting** badge ("Da riunione") wherever entries are listed one by one — the List, a cell's
entries, Everyone's hours — exactly while it is recorded on a meeting (a meeting since deleted included; moved to a project, a deal or other
work it shows none, moved back onto a meeting it shows it again: one predicate, `showsFromMeetingMark`), and its delete confirmation adds a
sentence whatever it is on now (it reads `origin` alone); a view of an older hours-api without `origin` reads every entry as
`person` (specs/20261112-meeting-hours, AC-2.1, AC-2.3, AC-2.7). The date field offers no day after today, Next stops at the current period and an address naming a
later week or month shows the current one. A month scrolls sideways with its row-label and Total columns pinned (`@operai/ui`
`DataTable`'s `pin`). Every hours page — My hours in either view and period, Everyone's hours, Settings — takes the full width
(`ToolLayout` `wide`, as EstimAI's), so switching view, period or tab never resizes the page. The table view's figures are folded in the
browser from ONE complete, all-or-nothing read of the period (`readAllEntries`, the export's walk), so a failed page is an error, never a
partial grid (specs/20261116-record-hours-in-place, ADR 20261116-week-view-sums-a-complete-read-in-the-browser). `hours-ui` also exposes
`./RecordHours`, not a route but a widget: a button that opens My hours' own entry dialog on a project, a deal or a task and records as
the person through the unchanged `POST /time-entries`. Hosts embed it through the shell's `HostExtension` seam as the extension
**`hours.recordHours`** (six plain strings in, nothing back, the same 5 s timeout and error boundary, and the host's own fallback, a link
to My hours): projects-ui's project page and task rows (the Tasks card, My tasks; beside the Meetings panel it already embeds) and
crm-ui's deal page and task rows (the Tasks page, every activity timeline). A host decides only whether to show it, from what it already
shows; hours-api still decides every save as the caller (ADR 20261116-record-hours-widget-through-the-host-extension-seam).

`hours-ui` exposes a third entry, **`./HostHours`**, the read twin of `./RecordHours` and likewise a widget, not a route: the **hours on a project or a
deal** — the total recorded (every person's, the entries on the meetings linked to it now included, with a line saying so) and a **Show breakdown**
disclosure, closed on every mount and kept in the DOM with `hidden`, holding the hours per work type (what has none, a meeting's included, is one
"Without a work type" group) and, only when the server sends it, per person. Hosts embed it as the extension **`hours.hostHours`**
(`{ on: 'project' | 'deal', targetId }`, two plain strings in, nothing back, the same 5 s timeout, error boundary and host fallback, "Hours are
unavailable. Reload the page to try again.") in **one "Hours" card per page**: projects-ui's project page, right after Details, with the consumption
block above the widget, and crm-ui's deal page, after Meetings and before the timeline, the widget alone. The widget makes ONE
`GET /time-entries/summary` on mount (none when the breakdown is opened); a failed read is its own warning with Retry and never a figure, and the page
and the rest of the card load regardless. A save made with Record hours broadcasts the content-free browser event **`operai:time-entry-recorded`** on
`window` (`{ on: 'project' | 'deal' | 'none', targetId }`, after a save that succeeded and never after a refused or failed one; its name and guard are
`src/lib/timeEntryRecordedEvent.ts`, a byte-identical copy in hours-ui and projects-ui kept by `mise run shared:check`); `HostHours` and projects-ui's
consumption block re-read from their owner when it names their own target and take no figure from the event, so nothing comes back to the host
(ADR 20261116-record-hours-widget-through-the-host-extension-seam, amended 2026-11-26; specs/20261112-project-hours AC-2.8).

**Consumption** on the project page (projects-ui `ConsumptionBlock`, over the pure `src/lib/consumption.ts`) sets the hours recorded on the project
against what its terms sold, composed in the browser from two complete answers (projects-api's `currentPeriod`, hours-api's summary), never a sum over
pages (ADR 20261126-a-figure-set-against-another-owners-figure-…). An hour package — yearly: each 12 months from its start date on its own, unused
hours never carried; capacity: from its start date to its expiry, or to today without one — shows its hours, the hours used in the period and the hours
left, or **Over by** the absolute figure once exceeded (never a negative), and an **Expired** badge on a capacity package past its expiry; a
`fixed_price` project shows man-days used against its estimated man-days (when known) and its max effort, a `t_and_m` one against the total of its
positions' planned man-days (a man-day is 8 hours, shown with one decimal); terms with nothing to compare (none, or an SLA and no hour package) leave
the widget alone in the card unless an end date has passed or is near (below). No amount, price or rate anywhere. Since 2026-11-27 (specs/20261112-project-hours
US-5) the block also carries **signals**: arithmetic of `consumption.ts` over what it already holds (the terms, the summary's two totals, the project's `state`),
the same for every `projects:access` reader and none per person (AC-5.27), drawn on the project page only and creating no task or notification (those are
specs/20261112-project-alerts'). The **consumed percentage** is the hours used (a package period's, else all) over the *reference* — a package's hours, a fixed
price's max effort or a time-and-material project's total planned man-days; a fixed price's estimated man-days is only a mark on the bar — rounded down by integer
division and uncapped (119 h 30 of 120 h reads 99 %, 216 h reads 180 %, D92). The **state** is decided on the exact minutes, never the rounded percentage: on track
below 80 %, close to the limit from 80 % to below 100 %, over from exactly 100 %, said "Limit reached" at exactly the reference and "Over the limit" above it with
one level, icon and tone (D87, D95), each state and date signal in words and an icon of its own (AC-5.10). The **excess** is the "Over by" fact ("Less than 0.1
man-day", never "0.0"). The **time elapsed**, in a pace line beside the percentage, is worked out for a package period with an end (a yearly package, a capacity
package with an expiry, an expired one included) and for a fixed price from its start date to its deadline: whole days, both ends counted, rounded down, 100 %
only from the day after the last day (AC-5.20). **Date signals** are one line each for a fixed price's deadline and any terms' end date: **passed** by N days
(graver) or **near**, today or 30 days or fewer ahead (milder), nothing beyond; they read the terms alone, so they also show while the hours cannot be loaded, for a
package not started and for an SLA-only project (a block of date lines alone). A closed or cancelled project shows no state and no date signal, and a capacity
package past its expiry no state (D91, D93). The **bar** (`ConsumptionBar`, projects-ui's own, `aria-hidden`: 0–125 % of the reference, ticks at 80 % and 100 %, the
part beyond 100 % striped and told apart by shape, a today mark, a fixed price's estimate diamond; no library change) only draws what the lines say (AC-5.11). Every
signal that reads today takes its day from `asOf`, projects-api's terms-view member stating the Europe/Zurich day the view was derived for, never from a clock:
`consumption.ts` holds no `Date.now(` and no `new Date(`, so the browser's own day never enters (AC-5.29, ADR 20261126-a-figure-set-against-another-owners-figure-…,
amended 2026-11-27). The bar uses Tailwind utilities no other source in the suite uses, and the suite's one sheet is the shell's, so the shell is rebuilt from the
same commit as projects-ui (no source change of its own; infra/README.md § Project hours release). **Known limitation, five cases of one cause:** a project page keeps
what was true on the Zurich day it was loaded on until it is reloaded, a Record hours save included — (a) a capacity package without an expiry is compared up to that
day, so hours recorded on a later day stay out of the block (used too low, left too high) while the panel's total includes them, the one case with no date on screen
to show it; (b) a yearly package's anniversary passing leaves the block on the period that has ended; (c) a package's start date arriving leaves it saying the
package has not started; (d) a capacity package's expiry passing shows "Expired" only after a reload, its figures right; (e) the time elapsed, the today mark and each
date signal stay on the loaded day, so a date that is today still says today after midnight, a date 31 days ahead is not yet near and a date that passes at
midnight is not yet passed, while the percentage, state and excess follow the hours (AC-5.28); a reload corrects each (accepted, specs/20261112-project-hours A52, D85,
D86, R8).

**The hours on a project include the hours recorded on the meetings linked to it now**, as a deal's always have (specs/20261112-time-tracking AC-2.6),
whoever recorded them; a relink moves them at the next read because nothing is stored on the entry. They count in the summary, in the Project filter of
My hours and Everyone's hours (a meeting's entry is listed with the line "Counts for project <name>"), in the totals grouped by project and in the
export's new **Counts for project** column (the 7th of its 10, after Counts for deal). A viewer who cannot read the project a meeting is linked to sees the entry but no name and no id; when
meetings-api cannot say which meetings are linked, a project-filtered view and a project's summary are refused as unavailable, never answered low
(specs/20261112-project-hours US-4, D78; ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route, amended 2026-11-26).

Backed by twelve Bun services: `auth` (identity + authorization), `estimai-api`,
`notify-api`, `refund-api`, `inventory-api`, `crm-api`, `meetings-api`, `projects-api`,
`activities-api`, `accounting-api`, `hours-api`, `social-api` (and the one Rust service, `letterhead-api`).

`accounting-api` is the owner of the accounting reference data (specs/20261119-accounting). It serves its own
screens (`accounting-ui`) and one narrow, read-only service read to `refund-api`, which reads the list **live** on every
operation as `system:refund-api` (scope `accounting.reference.read`), keeps no copy across requests and copies onto each
line, by natural key, what it books. See `### Accounting (specs/20261119-accounting)` under Domain language.

`activities-api` is the ninth service and is **backend-only**: it has no remote, no `TOOLS` entry and
no screen of its own. It holds the activities, tasks and task blockers of two hosts — the CRM
(pre-sales, about a company) and Projects (operational, about a project) — and the CRM and Projects
screens call it directly through `shell/session` (specs/20261110-activities, ADR 20261110-activities-service-access-delegated-to-host). The CRM's activity timeline
and task list, the project's Tasks card and the **My tasks** page at `/projects/tasks` all read from it.

`hours-api` is the eleventh service. It holds time entries — one person's own declaration of a duration, on one
day, on a project, a deal, a meeting or other work — and the categories and work types an admin manages. Its
screens are `hours-ui`'s (`/hours`); its permissions are `auth`'s `hours` catalog, which has **no `access`
resource** (the tool is ungated) and carries only `time-entry:read-all` and `time-list:manage`
(specs/20261112-time-tracking, ADR 20261112-hours-api-time-entries-own-service-hours-catalog, 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route, 20261112-hours-ui-ungated-remote).
It also records the **automatic entries** of a meeting's creator and Operai participants, from the hours facts `meetings-api` pushes to
its one service route, `POST /system/meeting-hours/v1/notices` (specs/20261112-meeting-hours, below). And it answers the hours on ONE record, a project or a
deal, as everyone recorded them, to whoever the record's owner says may read it: `GET /time-entries/summary` (specs/20261112-project-hours, below).

`social-api` is the twelfth service, behind **Postforge** (`social-ui`, `/social`). It holds brands, social accounts (Instagram first), the credential each account's owner connected
through Instagram's own OAuth sign-in, the metrics each hourly sync reads from the account (media and their snapshots) and the figures of the Metrics page, which it computes itself. Its permissions
are `auth`'s `social` catalog: `social:access` (see the tool and read everything in it), `content:manage` (read by no route of this spec: the editorial calendar's) and `account:manage` (every
change to a brand, an account or a connection), all global, `admin` holding all three and the seeded system role `social-editor` the first two. It calls **no service but `auth`** (`GET /authz/resolve`
with the caller's own JWT on every request, failing closed), holds no service client and sends no notification. Its credential is the suite's first third-party secret: an Instagram token encrypted
at rest (AES-256-GCM under the versioned `SOCIAL_TOKEN_KEYS`) and never returned, logged or put in a URL a log can read (specs/20261222-postforge, ADR 20261222-a-third-party-credential-…; connect flow:
ADR 20261222-a-third-party-account-is-connected-through-its-oauth-flow-…; release: `infra/README.md` § Postforge release runbook).

**Tagline:** *AI tools built by craftspeople, for craftspeople.*

---

## Project structure

```
operai/
├── estimai-ui/          # EstimAI tool — federated remote (React + Vite)
│   ├── src/
│   │   ├── components/              # ActivityTable, SummaryTable, MetricsBar, ParametersPanel,
│   │   │                            # Header, HelpDrawer, CollaboratorsDialog, ConflictBanner,
│   │   │                            # ImportOfferModal, TemplatePicker, …
│   │   ├── context/
│   │   │   └── EstimatorContext.tsx # Global state + persistence
│   │   ├── federation/              # Remote type declarations + test stubs (the `exposes` map —
│   │   │                            # App root + `./version`, ADR 20260803-suite-version-generated-file-federated-export — lives in vite.config.ts)
│   │   ├── hooks/
│   │   │   ├── useEstimator.ts      # All estimation computation logic
│   │   │   └── useImportOffer.ts    # One-time localStorage → estimai-api import offer
│   │   ├── lib/                     # api (apiFetch interceptor), authClient, estimatesApi,
│   │   │                            # collaboratorsApi, identity, ownerFilter, listFilters,
│   │   │                            # healthWarnings, pert, projects, templates, …
│   │   ├── pages/                   # EstimatesPage, EstimatePage
│   │   ├── router.tsx               # TanStack Router
│   │   ├── strings.ts               # UI copy — no hardcoded strings in components
│   │   ├── types.ts                 # Shared TypeScript interfaces
│   │   ├── EstimatorApp.tsx         # Top-level layout + state + XLSX export
│   │   └── main.tsx                 # Standalone dev entry only — production mounts via the shell
│   ├── package.json     # NOTE: no e2e here — every estimai journey lives in shell/e2e/ (see below)
│   └── vite.config.ts
│
├── shell/               # Suite host (Module Federation) — shared chrome + session; mounts remotes (specs/20260709-suite-shell, ADR 20260709-suite-frontend-module-federation).
│   │                    # Also owns identity-scoped non-tool screens: /account (ADR 20260804-shell-identity-scoped-non-tool-screens-account-route), /notify (ADR 20260713-notification-center-standalone-service-shell-seam),
│   │                    # the notification bell + SSE manager + ToastHost, the About modal (ADR 20260803-suite-version-generated-file-federated-export), the
│   │                    # floating slot (`openFloating`/`closeFloating` in shell/session, FloatingHost; ADR 20261110-shell-floating-slot-for-remote-widgets), the
│   │                    # host-extension seam (`shell/extensions`: `meetings.hostMeetings`, `meetings.recorderDock`, `hours.recordHours`, hours-ui's Record hours button
│   │                    # embedded by projects-ui and crm-ui, specs/20261116-record-hours-in-place, and `hours.hostHours`, hours-ui's read panel of a project's or a deal's hours,
│   │                    # `{ on: 'project' | 'deal', targetId }`, specs/20261112-project-hours) and
│   │                    # desktop push: the `/push-sw.js` service worker and the My profile push section (specs/20261111-push-notifications).
│   └── e2e/             # Playwright e2e for the WHOLE suite — every remote's journeys run through the
│                        # host, since a remote has no standalone authed bootstrap (specs/20260709-suite-shell retired
│                        # estimai-ui/e2e/ when it became a federated remote). helpers/: adminSession,
│                        # seedSession, estimaiFixtures, inviteFixtures, refundFixtures
├── refund-ui/           # Reimbursement tool — federated remote: expense requests, accounting review/decision,
│                        # monthly batch compile/pay (specs/20260716-refund-service, 008), and the Settings tab: mileage rates and the
│                        # accounting distribution email (specs/20260720-mileage-rate, 011; moved from admin-ui, ADR 20260720-mileage-rate-model-snapshot-admin-ui-composition amendment);
│                        # + WellD CH accounting (specs/20261118-refund-accounting-export): Settings has two views, selected by `?section=` (`general`: mileage rates and the distribution email;
│                        # `defaults`: the default ledger account of each of the 14 expense types, chosen among Accounting's active entries; no VAT default of any kind), a classification panel on each
│                        # line of the review page (the VAT code is optional, "None" is a choice), receipt numbers on lines and batches, and an accounting export card (Excel workbook download) on the batch page. The two views need `settings:read`, their
│                        # writes `settings:manage`. The ledger accounts, VAT codes and exchange-rate views moved to accounting-ui (specs/20261119-accounting): the retired `?section=accounting` and
│                        # `?section=exchange-rates` fall back to `general`, and a note on the defaults view points to the Accounting app
├── admin-ui/            # Admin tool — federated remote: roles/departments/users/permissions/invitations GUI
│                        # (specs/20260713-auth-roles-permissions, 006, admin-only) + audit log, employee address (specs/20260803-employee-address, ADR 20260804-employee-address-auth-identity-attribute-1to1-table/0032)
│                        # and the waiting list: access requests from allowed-domain colleagues without an invitation, approved into an invitation or dismissed (specs/20261105-signup-gate, ADR 20261105-access-only-by-invitation-waiting-list/0072)
├── notify-ui/           # Notification center — federated remote: the /notify page, reached from the header bell (specs/20260713-notification-center, ADR 20260713-notification-center-standalone-service-shell-seam)
├── inventory-ui/        # Inventory tool — federated remote (port 5178): exposes ./App (gated, /inventory), ./MyDevices
│                        # (ungated, /devices; ADR 20261006-ungated-second-federated-entry-of-a-gated-remote) and ./version; calls inventory-api and auth's user directory
│                        # through shell/session (no VITE_* of its own) (specs/20261006-hardware-inventory)
├── crm-ui/              # CRM tool — federated remote (port 5179): exposes ./App (gated, /crm) and ./version; calls
│                        # crm-api, activities-api and auth's user directory through shell/session (specs/20261101-crm, ADR 20261101-crm-tool-shape-and-authorization/0053, 028);
│                        # embeds hours-ui's Record hours (`hours.recordHours` via shell/extensions) on the deal page and the task rows (specs/20261116-record-hours-in-place)
│                        # and, in one "Hours" card after Meetings, hours-ui's read panel of the deal's hours (`hours.hostHours`, `src/components/HoursSection.tsx`, specs/20261112-project-hours)
├── meetings-ui/         # Meetings tool — federated remote (port 5180): exposes ./App (gated, /meetings; the retired
│                        # ./MyMeetings' /my-meetings redirects there, ADR 20261104-meetings-tool-shape-visibility-by-participation amendment), ./HostMeetings (panel embedded by hosts via shell/extensions,
│                        # ADR 20261104-host-extension-federated-panel-through-the-shell), ./RecorderDock (the shell's floating recorder widget, ADR 20261110-shell-floating-slot-for-remote-widgets) and ./version;
│                        # calls meetings-api and auth's user directory through shell/session
│                        # (specs/20261104-meetings)
├── projects-ui/         # Projects tool — federated remote (port 5181): exposes ./App (gated, /projects) and ./version; calls
│                        # projects-api, activities-api (project tasks, My tasks) and auth's user directory through
│                        # shell/session (specs/20261103-projects, 028, ADR 20261103-projects-tool-shape-and-authorization); embeds through
│                        # shell/extensions Meetings' panel (`meetings.hostMeetings`) on the project page (specs/20261104-meetings A18) and
│                        # hours-ui's Record hours (`hours.recordHours`) on the project page and the task rows (specs/20261116-record-hours-in-place);
│                        # one "Hours" card right after Details (`HoursSection`: `ConsumptionBlock` and its bar `ConsumptionBar` over the pure `src/lib/consumption.ts`, whose signals of US-5 read projects-api's `asOf` and no clock, calling hours-api's summary through
│                        # `shell/session`'s `getHoursApiBaseUrl()`, then hours-ui's read panel `hours.hostHours`), re-read on `operai:time-entry-recorded` (specs/20261112-project-hours);
│                        # the service desk (specs/20261221-service-desk): one **Desk** card on the project page of a project with a client company (`DeskCard`, `DeskGuests`, read once by `DeskProvider`/`useDeskResource` in
│                        # `hooks/useDesk.ts`, calls through `lib/deskApi.ts`; activate, deactivate and reactivate, change the default assignee, add and remove guests (from the client company's CRM contacts too), the desk's title; the `PATCH` writes on the desk's `If-Match` version), the
│                        # **Ticket** badge on a task card, row and drawer (the ticket owner in the drawer), a **Tickets only** checkbox in the Tasks card (`ticket=only`) and a **Ticket for** field in the Add-task form (a listed guest, set at creation, never in Edit)
├── desk-portal/         # The service desk **portal** (port 5190): a standalone Vite + React app for guests, own Vercel project; NOT a remote, NOT a `TOOLS`
│                        # entry, no shell and no Operai session; calls only projects-api `/portal/v1/*`; compiles @operai/ui itself, so it is rebuilt on every
│                        # library change (specs/20261221-service-desk-portal; desk-portal/README.md)
├── accounting-ui/       # Accounting tool — federated remote (port 5183; 5185 in the e2e preview): exposes ./App (gated, /accounting) and ./version; calls
│                        # accounting-api through shell/session (`VITE_ACCOUNTING_API_URL` is the shell's, no VITE_* of its own). Routes `/accounting/ledger-accounts`,
│                        # `/accounting/vat-codes`, `/accounting/exchange-rates`, each with `?entity=` (a person sees only the entities their grant covers; the switcher
│                        # appears with two or more) — add, deactivate and reactivate accounts and VAT codes, read and correct the monthly rates; write controls follow
│                        # `/v1/me` `canManage`, never `usePermissions()` (specs/20261119-accounting, ADR 20261119-accounting-reference-data-belongs-to-accounting-api-…).
│                        # Moved from refund-ui with `git mv`
├── hours-ui/            # Hours (time tracking) — federated remote (port 5184): exposes ./App (UNGATED, mounted at the shell's
│                        # `/hours/$`, NOT a TOOLS entry; My hours as a table view, week or month (`/hours`, `?view=month`), or a List (`?view=list`), plus Everyone's hours for `time-entry:read-all`, ADR 20261112-hours-ui-ungated-remote),
│                        # ./RecordHours (a widget, not a route: the Record hours button other tools embed through shell/extensions `hours.recordHours`,
│                        # ADR 20261116-record-hours-widget-through-the-host-extension-seam, which also broadcasts `operai:time-entry-recorded` after a save), ./HostHours (the read twin: the total hours of a
│                        # project or a deal and a closed breakdown, embedded by hosts as `hours.hostHours`, ADR 20261126-a-figure-set-against-another-owners-figure-…) and ./version; calls hours-api through shell/session
│                        # (`getHoursApiBaseUrl()`, `VITE_HOURS_API_URL` is the shell's) and, as the person, projects-api, crm-api, meetings-api and
│                        # activities-api for its pickers (specs/20261112-time-tracking, specs/20261116-record-hours-in-place, specs/20261112-project-hours: the Project filter, the
│                        # by-project totals and the export's Counts for project column count a project's linked meetings)
├── social-ui/           # Postforge — federated remote (port 5188; 5189 in the e2e preview): exposes ./App (gated, /social) and ./version; calls social-api through shell/session
│                        # (`getSocialApiBaseUrl()`, `VITE_SOCIAL_API_URL` is the shell's, no VITE_* of its own). Routes `/social/metrics` (the Metrics page, `?account=`; `/social` redirects to it), `/social/accounts` (brands,
│                        # accounts, Connect, Reconnect, Sync now, Disconnect) and `/social/connect/instagram`, the OAuth return the splat serves inside the same access gate; its own `ViewsChart` (no
│                        # chart library); every control but Sync now follows `account:manage` as social-api reports it; imports `@operai/ui`'s `Loading`, `LoadFailure`, `PermissionDenied` and `Saved`
│                        # (specs/20261222-postforge)
├── operai-ui/           # @operai/ui — the DESIGN SYSTEM (ADR 20261031-shared-ui-library-consumed-as-source): tokens/themes/fonts + component classes
│                        # (rules in src/styles/tokens.core.css; tokens.css = the Google Fonts import + that file, re-exported by shell/tokens.css), React components (src/components),
│                        # Storybook (`mise run ui:storybook`), rules in docs/. NOT an app: never built or deployed;
│                        # the shell compiles its source and shares it with every remote as a Module Federation
│                        # singleton (`import: false` in the remotes, ADR 20261114-operai-ui-shared-singleton-provided-by-the-shell). Used by every frontend;
│                        # desk-portal compiles it into its own bundle
│
├── auth/                # Bun + Hono authentication service — invitation-only entry: sign-in creates a user only for an
│                        # allowed-domain (`ALLOWED_SIGNUP_DOMAINS`) email holding a live invitation (or the bootstrap admin, also allowed-domain only); an allowed-domain email without one joins a waiting list (`access_request`), an outside-domain one is refused (nothing recorded) (specs/20261105-signup-gate, ADR 20261105-access-only-by-invitation-waiting-list/0072)
│                        # + teams (specs/20261126-teams, ADR 20261126-teams-live-in-auth-grant-nothing-…): `src/teams/` — admin routes `/admin/teams*` (`requireAdmin`, `baseVersion` writes, archive never delete) and the service read `GET /system/teams` (scope `teams:read`, `sub` → app binding); a team grants nothing and the resolver never reads it
│   ├── src/
│   │   ├── auth/        # better-auth config, middleware (requireAuth/requireAdmin), routes
│   │   ├── authz/        # authorization (specs/20260713-auth-roles-permissions, ADR 20260713-authz-hand-rolled-rbac-abac-epoch-claims): resolver, /authz/me, catalog, audit, seed; user directory (ADR 20261006-user-directory-endpoint-capability-gated) and the
│   │   │                 # `handoff:take`-gated holders listing `GET /authz/users/holders` (specs/20261103-projects-handoff, ADR 20261105-handoff-take-and-purchase-order-receive-capabilities-auth-holders-listing-amends-0047)
│   │   ├── admin/        # admin API — roles/departments/users routes + last-admin guard; user soft-delete + bulk (specs/20260713-user-invitations)
│   │   ├── invitations/  # invitation lifecycle + admin API (create/list/resend/revoke); notify email trigger (specs/20260713-user-invitations, ADR 20260714-invitation-activation-hooks-soft-delete-lifecycle/0013)
│   │   ├── invite/       # hosted invite landing page (GET /invite, bilingual) + state JSON (specs/20260713-user-invitations)
│   │   ├── signin/      # hosted sign-in page (Google/GitHub)
│   │   ├── test-auth/   # dev/test-only session-mint endpoint (gated)
│   │   ├── jwks/        # JWKS endpoint (RS256 public key)
│   │   ├── health/      # Health check routes
│   │   ├── openapi/     # OpenAPI registry (zod-openapi + Scalar)
│   │   └── lib/         # db (Prisma), env validation, errors
│   ├── prisma/          # Schema + migrations (PostgreSQL)
│   └── package.json
│
├── estimai-api/         # Bun + Hono + TypeScript backend — estimate persistence (specs/20260606-estimate-persistence, ADR 20260703-estimate-persistence-jsonb-document/0005);
│                        # + record-level collaborator ACL, optimistic concurrency, live identity resolution
│                        # (specs/20260807-estimate-sharing, ADR 20260807-record-level-acl-resource-server-owned-access-primitive/0037/0038/0039/0040); + `GET /system/estimates/{id}/summary` for a
│                        # scoped service credential (specs/20261103-projects-handoff, ADR 20261104-estimai-api-first-system-route-estimate-man-days-for-a-service-credential)
├── notify-api/          # Bun + Hono + TypeScript backend — notification persistence + SSE push, ticket-authed stream (specs/20260713-notification-center, ADR 20260713-sse-stream-auth-short-lived-ticket/0009); + email delivery channel via Resend, internal /system/emails (specs/20260713-user-invitations, ADR 20260714-notify-api-email-channel-service-trust); + internal /system/notifications for cross-user push (specs/20260716-refund-service, ADR 20260716-system-notifications-cross-user-trigger); + Web Push channel (VAPID, encrypted payloads) with user-JWT `/push/config` and `/push/devices` routes, off by default (`PUSH_ENABLED`, specs/20261111-push-notifications, ADR 20261111-web-push-encrypted-payloads-not-fcm/0085)
├── refund-api/          # Bun + Hono + TypeScript backend — reimbursement persistence; authorization-enforcing
│                        # resource server + EU object storage for receipts (specs/20260716-refund-service, ADR 20260716-refund-api-authorization-enforcing-resource-server/0015/0016);
│                        # + batch compile/PDF/paid lifecycle (specs/20260719-refund-monthly-processing, ADR 20260716-immutable-financial-audit-trail-refund–0022), mileage rates
│                        # (specs/20260720-mileage-rate, ADR 20260720-mileage-rate-model-snapshot-admin-ui-composition/0024/0025), settings store (specs/20260722-refund-settings, ADR 20260722-refund-settings-append-only-self-auditing-store/0028/0029)
│                        # + WellD CH accounting export (specs/20261118-refund-accounting-export): `src/accounting/` (ledger accounts, VAT codes, defaults, classification, receipt numbers, the XLSX journal export) and
│                        # the one-off, operator-run `scripts/accounting-release.ts` (`bun run accounting:release [--dry-run] --register <xlsx> (--propose <csv> | --pairing <csv>) [--sheet <name>] [--offsets <csv>] [--defaults <json>]`; propose, check, then run; exit statuses 0,1,2,4,5,6,7,8,9, 3 retired: infra/README.md § Accounting release runbook), not in the Docker image
│                        # (infra/README.md § Release runbook)
│                        # + since specs/20261119-accounting refund-api keeps NO ledger accounts, VAT codes or exchange rates of its own: `src/accounting/accountingClient.ts` reads them live from
│                        # accounting-api (`ACCOUNTING_INTERNAL_URL`, required at startup; 10 s deadline, no cache across requests), a line carries a copy by natural key (account number and name,
│                        # VAT code and rate, exchange rate and month), `GET /accounting/options` feeds the pickers, and the fetch from the federal source moved to accounting-api
│                        # (`REFUND_FX_SOURCE` is removed). The per-type default accounts stay here (14 types, accounts only; since the 2026-11-19 sign-off there is no VAT default and no foreign-currency VAT designation)
├── inventory-api/       # Bun + Hono + TypeScript backend (port 8083, DB `inventory`) — hardware register; authorization-enforcing
│                        # resource server, entity-scoped (ADR 20260716-refund-api-authorization-enforcing-resource-server/0015 lineage); depreciation derived on read, closed years
│                        # snapshotted (ADR 20261006-depreciation-derived-on-read-closed-years-snapshotted); invoice files in its own EU bucket; pushes to notify-api with a scoped
│                        # service JWT (ADR 20261006-scoped-service-jwt-fourth-notify-caller). scripts/import-legacy.ts = one-off register import (specs/20261006-hardware-inventory)
│
├── crm-api/             # Bun + Hono + TypeScript backend (port 8084, DB `crm`) — companies, contacts, deals + pipeline,
│                        # offers; authorization-enforcing (crm:access, entity-scoped deal:manage, contact:erase),
│                        # optimistic concurrency via If-Match (specs/20261101-crm, ADR 20261101-crm-tool-shape-and-authorization). Its activities and tasks live in
│                        # activities-api since specs/20261110-activities; crm-api is the CRM host that answers activities-api's
│                        # `POST /activity-host/v1/resolve` and holds the scope `activities.write` for its `/system/v1/*`
│                        # calls; + `GET /system/deals` and `GET /system/contacts` for projects-api (specs/20261103-projects-handoff, ADR 20261104-projects-handoff-live-reads-between-crm-and-projects-over-service-credentials/0094);
│                        # a deal's resolve item also states `involved` and `ownerUserId` (the deal's owner as a role) for hours-api (specs/20261112-time-tracking, specs/20261112-project-hours)
├── meetings-api/        # Bun + Hono + TypeScript backend (port 8085, DB `meetings`, single replica) — meetings, transcripts,
│                        # summaries, templates, cited Q&A; authorization-enforcing (`meetings:access`, `template:manage`,
│                        # `meeting:erase`) but creator/participant reads need only a JWT (ADR 20261104-meetings-tool-shape-visibility-by-participation); audio ONLY in its own EU
│                        # bucket (`MEETINGS_S3_*`, 29-day lifecycle verified at startup, ADR 20261104-audio-retention-bucket-lifecycle-verified-at-startup); in-process durable job
│                        # runner (ADR 20261104-durable-job-runner-work-queued-state-derived); Gemini (transcription) + Claude on Vertex AI, EU (ADR 20261110-meetings-transcription-gemini-on-vertex-eu/0069/0061); host contract
│                        # with crm-api (ADR 20261104-meeting-host-contract-resolve-and-notices); pushes to notify-api as `system:meetings-api` (specs/20261104-meetings);
│                        # + an until-delivered outbox, `hours_notice`, that tells hours-api each meeting's hours facts (`src/hours/`, `HOURS_API_URL`, scope
│                        # `meeting-hours-notices.send`, specs/20261112-meeting-hours, ADR 20261124-meeting-hours-facts-pushed-by-their-owner-…);
│                        # its `GET /system/meetings/hosts` (hours-api only) takes exactly one of `ids`, `dealId` or `projectId` — the meetings linked now to a CRM deal or a
│                        # Projects project (specs/20261112-time-tracking, specs/20261112-project-hours)
├── projects-api/        # Bun + Hono + TypeScript backend (port 8086, DB `projects`) — projects, their team, terms and purchase
│                        # order, the Bexio order id; authorization-enforcing (projects:access, entity-scoped project:manage,
│                        # handoff:take, purchase-order:receive, purchase-order:bexio), If-Match on every write, no money; reads
│                        # CRM company names from crm-api with a scoped service credential (specs/20261103-projects, ADR 20261103-projects-tool-shape-and-authorization/0080); + the
│                        # to-start queue of won deals, taking a deal into a project + terms + purchase order, the deal's
│                        # estimate man-days, the PO's referent and ops-manager picker, all read live, and a notification to
│                        # the ops-manager (specs/20261103-projects-handoff, ADR 20261104-projects-handoff-live-reads-between-crm-and-projects-over-service-credentials–0094); the Projects host of activities-api
│                        # (`POST /activity-host/v1/resolve`, specs/20261110-activities) — it never stores tasks; the terms view's `hourPackage.currentPeriod` is derived on
│                        # read (`src/terms/packagePeriod.ts`, at the Europe/Zurich business day, `src/lib/businessDay.ts`), the view states that day as `asOf` (US-5), and a project's resolve item states `projectManagerId`
│                        # for hours-api (specs/20261112-project-hours); + the service desk (specs/20261221-service-desk): `src/desk/` — a project's desk, its list of guests and their entries, `desk.routes.ts`
│                        # and `desk.guests.ts` (ADR 20261221-a-guests-identity-lives-only-in-projects-api-and-other-services-hold-an-opaque-guest-id), and the resolve answers a desk's guests as `related`;
│                        # the guests' portal API (`src/desk/portal/`, `/portal/v1/*`) and the desk-ticket path to activities-api (`src/desk/deskTickets.ts`)
├── activities-api/      # Bun + Hono + TypeScript backend (port 8087, DB `activities`) — activities, tasks, task blockers and
│                        # the meeting mirror state for the CRM (pre-sales) and Projects (operational); NO permission catalog:
│                        # every access decision is asked of the host as the caller (`POST /activity-host/v1/resolve`),
│                        # failing closed; maintenance switch `ACTIVITIES_MAINTENANCE`; pushes to notify-api as
│                        # `system:activities-api`; scripts/import-crm-activities.ts = one-off CRM copy (specs/20261110-activities,
│                        # ADR 20261110-activities-service-access-delegated-to-host/0082/0083). No UI: backend-only; since specs/20261221-service-desk a project task may carry
│                        # the immutable ticket mark `ticketGuestId` (an opaque guest id, never a name or address)
├── accounting-api/      # Bun + Hono + TypeScript backend (port 8089, DB `accounting`) — the accounting reference data of each legal entity: ledger accounts and VAT codes
│                        # (identified by number / code within an entity, never edited or deleted, only deactivated and reactivated) and the monthly average exchange rates (fetched on demand
│                        # from the AFC/ESTV's monthly average rates for VAT, served by the BAZG backend, or typed and corrected by a manager; `ACCOUNTING_FX_SOURCE=bazg|off`); authorization-enforcing (`accounting:read` / `accounting:manage`,
│                        # entity condition, no `access` action; `GET /v1/me` says which entities the caller covers and whether it manages them); user routes `/v1/entities/{entity}/…`;
│                        # one service-only read `GET /system/v1/entities/{entity}/reference-data` and `/rates` behind a scoped service JWT (scope `accounting.reference.read`, `sub`
│                        # allowlist, `aud=SERVICE_AUDIENCE`, one identical 401), the only consumer being refund-api. `scripts/seed-welld-ch.ts` (`bun run seed:welld-ch [--dry-run]`) is the
│                        # one-off, operator-run, optional load of WellD CH's signed-off list (19 ledger accounts, 6 VAT codes: IPM81, IPM77, IP00, BZM81, IPM26, IPM38) from `scripts/data/seed.welld-ch.json`; in the Docker image (`scripts/` is copied, its tests are not), so it runs inside the service
│                        # with `railway ssh` or from a checkout. Per-entity catalog cap (`CATALOG_CAPS`): at most 200 ledger accounts and 50 VAT codes per entity,
│                        # deactivated ones included; since entries are never deleted it is a lifetime limit, reached → 409 `catalog_full` {limit} (keeps the
│                        # reference-data answer well under refund-api's 256 KiB read cap; the operator seed does not check it)
│                        # (specs/20261119-accounting, ADR 20261119-accounting-reference-data-belongs-to-accounting-api-…/20261119-on-demand-outbound-work-…)
├── letterhead-api/      # Rust (axum + tokio, Typst embedded as a library) backend (port 8088, DB `letterhead`, bucket
│                        # `letterhead`) — lays out a whole document for every tool; the ONE service that is not Bun/Hono/TypeScript
│                        # (ADR 20261116-letterhead-api-is-a-rust-service-with-typst-embedded-for-document-layout-only; see ### Rust service).
│                        # Cargo workspace: engine/ (pure) + api/ (HTTP supervisor); package.json is a Changesets shim only
│                        # (specs/20261116-letterhead-service)
├── hours-api/           # Bun + Hono + TypeScript backend (port 8090, DB `hours`) — time entries (a person's hours on a project, a deal,
│                        # a meeting or no entity), time categories and work types; own hours need only a JWT, everyone's hours is the
│                        # oversight path (`time-entry:read-all`, live, fail closed), the lists need `time-list:manage` (ADR 20261112-hours-api-time-entries-own-service-hours-catalog);
│                        # whether a person may record on a project, deal or meeting is asked of its owner as the caller, failing
│                        # closed (ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route); reads a meeting's current deal or project, and the meetings linked to a deal or project, from meetings-api `GET /system/meetings/hosts` with its own
│                        # service credential (scope `meetings.hosts.read`); no If-Match, no notifications (specs/20261112-time-tracking);
│                        # + `POST /system/meeting-hours/v1/notices`, its one service-JWT route (scope `meeting-hours-notices.send`, `sub` `system:meetings-api`
│                        # only): the automatic entries of a meeting's creator and Operai participants, `src/meetingHours/` (specs/20261112-meeting-hours,
│                        # ADR 20261124-meeting-hours-facts-pushed-by-their-owner-…, 20261124-a-system-written-time-entry-follows-its-source-fact-only-…);
│                        # + `GET /time-entries/summary` (`src/summary/`): the hours on one project or deal, everyone's, for whoever its owner says may read it, per person only
│                        # for the project's manager, the deal's owner or a `time-entry:read-all` holder; the `projectId` filter and by-project totals count the meetings linked to a
│                        # project (specs/20261112-project-hours, ADR 20261126-a-record-hours-summary-is-authorised-by-the-records-owner-…)
├── social-api/          # Bun + Hono + TypeScript backend (port 8091, DB `social`, own EU bucket `social`) — brands, social accounts, the Instagram connect flow, the encrypted credential
│                        # (`src/crypto/`, `src/lib/secret.ts`, `src/lib/redact.ts`), the Instagram client with constant hosts (`src/instagram/`), the hourly sync runner claimed by one statement
│                        # (`src/sync/`), thumbnails copied from an allowlisted CDN host (`src/thumbnails/`) and the Metrics read model; authorization-enforcing (`social:access`, `account:manage`
│                        # on every write; live `/authz/resolve`, fails closed); calls auth only; no notification, no `/system/*` route. Operator scripts in its image: `credentials:key-versions`,
│                        # the one-off `import:prototype` (dry run by default; `PROTOTYPE_DATABASE_URL` from the environment only) and, for the dev stack and the e2e, `fake:instagram` (loopback :4999)
│                        # (specs/20261222-postforge, ADRs 20261222-*)
├── .railway/           # railway.ts — the Railway project as code (services, Postgres, buckets, domains, build/deploy,
│                        # replicas, EU region); variables unmanaged; plan → apply by a person (ADR 20261113-railway-infrastructure-as-code)
├── docs/adr/            # Architecture Decision Records (0001–0094; see ## Architecture decisions)
├── docs/ui-inconsistencies.md  # UI/UX audit across the six frontends, with what each migration fixed
├── infra/               # Deploy/verify scripts + the cross-service env contract notes (README.md);
│                        # provision-tool.sh audits/applies one tool's Railway IaC block, creates its database, Vercel project and DNS
│                        # (runbook: .claude/skills/provision-tool); meetings-bucket-policy.sh applies/verifies the audio
│                        # bucket's 29-day lifecycle rule, versioning off and CORS (specs/20261104-meetings)
├── tools/env-doctor/    # Pre-deploy cross-service env-contract checker (`mise run env:doctor`)
├── scripts/             # Release tooling — version.mjs (umbrella bump), tag.mjs, check-changeset.mjs
├── .github/workflows/   # changeset-check.yml, env-doctor.yml
├── compose.yaml         # Local PostgreSQL 17 (host port 5435) + MinIO (S3 :9000, console :9001)
├── lerna.json           # The package list Changesets reads — NOT a pnpm/Bun workspace (see ### Git)
├── mise.toml            # Node 24, corepack-managed pnpm, Rust 1.100.0 (letterhead-api); `mise run dev` / `dev:letterhead` / `db:migrate` / `changeset` /
│                        # `release:version` / `release:tag` / `env:doctor`
└── specs/               # Spec-driven workflow (YYYYMMDD-slug; 20261006-hardware-inventory and 20261101-crm are in progress; see below)
```

---

## Tech stack

### Frontends (shell, estimai-ui, refund-ui, admin-ui, notify-ui, inventory-ui, crm-ui, meetings-ui, projects-ui, letterheads-ui, accounting-ui, hours-ui, social-ui)
All of them share one stack. Each is installed and deployed on its own (no npm workspace).

- **Runtime:** Node 24 via mise (pnpm via corepack, see `mise.toml`)
- **Package manager:** pnpm
- **Framework:** Vite 8 + React 19 (TypeScript)
- **Composition:** Module Federation (`@module-federation/vite`) — the shell is the host, the
  others are remotes whose URLs resolve at runtime per-env, never build-baked (ADR 20260709-suite-frontend-module-federation)
- **Routing:** TanStack Router
- **Auth/session:** better-auth client; in-memory JWT + `apiFetch` interceptor, owned by
  `shell/session` and reused by every remote (ADR 20260607-jwt-in-memory-never-web-storage/0002)
- **Testing:** Vitest (unit/component) per app; e2e for the WHOLE suite lives in `shell/`
  (`cd shell && pnpm e2e`) — a federated remote has no standalone authed bootstrap, so its
  journeys run through the host
- **Fonts:** DM Sans, DM Mono, Syne (Google Fonts)
- **Styling:** Tailwind CSS 4
- **Design system:** `@operai/ui` (`operai-ui/`, ADR 20261031-shared-ui-library-consumed-as-source) — tokens, themes, component classes and
  React components, compiled from source by the shell and shared with every remote as a Module
  Federation singleton — remotes declare it with `import: false` and never bundle it; each app
  resolves it through a `link:../operai-ui` devDependency, never a Vite alias (an alias bypasses the
  sharing); `resolve.dedupe` + tsconfig `paths` as before (ADR 20261114-operai-ui-shared-singleton-provided-by-the-shell; see `operai-ui/README.md`);
  the rich-text entry is still compiled by each remote that uses it (TipTap is not in the shell);
  showcased in its own Storybook 10
- **Lint/format:** ESLint 9 (flat config) + Prettier
- **Deploy:** Vercel, one project per frontend (auto-deploy on push to `main`)

`desk-portal` shares this stack and is the exception to the shell-bound points above: no Module Federation, no `shell/session`, its own
fonts and content policy, `@operai/ui` compiled through a **Vite alias**
(ADR 20261221-the-desk-portal-is-a-standalone-app-outside-the-shell-that-compiles-operai-ui-itself; desk-portal/README.md).

estimai-ui additionally uses:
- **Tables:** TanStack Table v8; **drag & drop:** `@dnd-kit`
- **Export:** none. The XLSX, client XLSX and PDF exports were removed on 2026-11-23
  (owner: they no longer worked and nobody needed them), with `exceljs`, `xlsx`, `jspdf`
  and `jspdf-autotable`. What stays is the estimate as JSON: the editor's Export JSON
  (`lib/projects.ts` `exportProjectToJson`) writes the file the list's Import JSON reads back, and
  the editor's Import JSON replaces an open estimate's parameters, releases and activities with a
  file's (its `name` and `author` ignored; asks first when activities would be lost; editors only).
- **Sharing:** account-based collaborators only (specs/20260807-estimate-sharing). The anonymous
  link share (`lz-string` payload in a URL fragment + `qrcode`) was removed on
  2026-08-09 — an estimate is never viewable without an Operai account.

admin-ui additionally calls the Google Places API (New) browser-direct with a
referrer-restricted key for address autocomplete — never proxied through `auth`, and it
degrades silently when the key is absent (ADR 20260804-google-places-browser-direct-referrer-restricted-key).

hours-ui additionally builds its XLSX export in the browser (`exceljs`, lazy-loaded, from every page of
`GET /time-entries` — hours-api never builds a file) and uses the `@operai/ui` components and formatters added
for it: `SearchPicker` (a server-side search in a `Field`-wrapped `Combobox`), `ExportButton`, and
`formatDuration`'s `short` style ("2 h 30") and `formatMonth` (specs/20261112-time-tracking), and, for the month, `DataTable`'s column
`pin` (a remote on a shell that predates it shows the month unpinned). Its table view (`/hours`, a week or a month) is the one view that sums
its own figures in the browser, over one complete read of the period through the same walk
(ADR 20261116-week-view-sums-a-complete-read-in-the-browser, amended 2026-11-19, specs/20261116-record-hours-in-place); its `./RecordHours` entry imports
only the entry dialog, `hoursApi` and the pickers, never `exceljs`, the pages or hours-ui's router, because it renders in a host's tree; `./HostHours` follows
the same rule (`hoursApi`, its strings, `@operai/ui`, the entry list's `Duration` with what `EntryRow` imports, the pure `lib/personName` and the event's
`lib/timeEntryRecordedEvent`; `HostHours.graph.test.ts` holds it as an allowlist, so a new import is a decision taken in the test) and sums and sorts nothing: every figure
and every order in it is the server's (specs/20261112-project-hours). projects-ui's consumption (`src/lib/consumption.ts`) is the other place a figure is
computed in a browser: arithmetic over two complete answers, in whole minutes and integer tenths of a man-day (`tenths = roundHalfUp(minutes × 10 / 480)`).

### Auth service (auth)
- **Runtime:** Bun (`bun run --hot` for dev)
- **Framework:** Hono + `@hono/zod-openapi` (Scalar API reference)
- **Auth:** better-auth — OAuth (Google, GitHub) + session management; hosted sign-in page
- **Tokens:** RS256 JWT issuance (`jose`) + JWKS endpoint; keypair via env vars
  (`JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY`), generated locally with openssl — `.pem`
  files are gitignored, never commit them
- **Origin trust:** `ALLOWED_ORIGINS` feeds BOTH the Hono CORS layer and better-auth's
  `trustedOrigins` (sign-out and other session-mutating calls). Never set
  `BETTER_AUTH_TRUSTED_ORIGINS` — it bypasses that validated allowlist.
- **Database:** PostgreSQL via Prisma 7 (`@prisma/adapter-pg`)
- **Errors:** Effect TS; RFC 7807 Problem JSON
- **Secrets:** 1Password references via `.envrc` (direnv); see `auth/.env.example`
- **System endpoints' limits (specs/20261111-push-notifications US-7, ADR 20261112-system-endpoints-limited-per-verified-service):** `POST /system/service-token` and
  `POST /system/users/contact` verify the credential first, then count against the verified calling
  service only — 300 tokens (`SERVICE_TOKEN_SERVICE_LIMIT`) and 600 contact lookups
  (`USERS_CONTACT_SERVICE_LIMIT`) per service per window (`SYSTEM_RATE_WINDOW_MS`, 10 min) — plus one
  per-source-address count of 20 invalid credentials (`SYSTEM_INVALID_CREDENTIAL_LIMIT`) shared by both
  routes. One byte-identical 429 with `Retry-After`. `SERVICE_TOKEN_RATE_*` are retired and ignored (env-doctor flags them).

### Resource backends (estimai-api, notify-api, refund-api, inventory-api, crm-api, meetings-api, projects-api, activities-api, accounting-api, hours-api, social-api)
All eleven share the `auth` service's shape (see ADR 20260703-estimai-api-bun-hono-typescript — one backend stack across the monorepo, with ONE exception, the Rust `letterhead-api`: see **### Rust service**;
it supersedes the earlier Kotlin/Spring intention). Six are implemented; `meetings-api` is in
progress (specs/20261104-meetings).

- **Runtime/framework:** Bun + Hono + `@hono/zod-openapi` (Scalar API reference)
- **Persistence:** Prisma 7 + PostgreSQL, own logical DB per service
- **Auth:** JWKS resource servers — verify the `auth` service's RS256 JWT via its JWKS
  endpoint, pinned to RS256 + issuer, and **require `AUTH_AUDIENCE`** to check the `aud`
  claim or they reject every token with 401 (ADR 20260703-jwt-resource-server-remote-jwks/0010)
- **Errors:** Effect TS; RFC 7807 Problem JSON
- **Deploy:** Railway, EU region (data residency requirement)

Per-service specifics:
- `estimai-api` — estimate persistence as a JSONB document + listing columns (ADR 20260703-estimate-persistence-jsonb-document);
  record-level collaborator ACL owned by the service itself, not `auth`'s catalog (ADR 20260807-record-level-acl-resource-server-owned-access-primitive);
  optimistic concurrency via integer `version` + required `If-Match`/`ETag` (ADR 20260807-optimistic-concurrency-version-if-match-cas-amends-0004).
  It deliberately is **not** an authorization-enforcing resource server, with ONE exception
  (specs/20261108-estimate-list-oversight, ADR 20261108-estimai-oversight-permission-amends-0036): read-only oversight of every estimate for holders of `estimate:read-all`
  (seeded to `admin`), resolved live from `auth` only on that path and failing closed there.
  It stores the CRM deal an estimate belongs to (`crmDealId`), set only by crm-api's
  deal-link notices (ADR 20261108-crm-pushes-deal-links-to-estimai).
  Its other `/system/*` route, `GET /system/estimates/{id}/summary` (scope `estimai.estimates.read`,
  `SERVICE_AUDIENCE` JWT only), is read by projects-api and returns `{ id, name, manDays }`, never
  the estimate's content (specs/20261103-projects-handoff, ADR 20261104-estimai-api-first-system-route-estimate-man-days-for-a-service-credential).
- `inventory-api` — hardware register (specs/20261006-hardware-inventory): authorization-enforcing like `refund-api`
  (live `auth GET /authz/resolve`, fails closed, entity-scoped ABAC) with `inventory:access`,
  `asset:manage`, `ledger:manage`; `/me/*` routes need only a valid JWT and scope to `sub`
  (ADR 20261006-ungated-second-federated-entry-of-a-gated-remote); depreciation derived on read, immutable snapshots on fiscal-year close
  (ADR 20261006-depreciation-derived-on-read-closed-years-snapshotted); invoice files in its OWN EU bucket via presigned URLs (`INVENTORY_S3_*`);
  a notify caller, authenticating with a 5-minute scoped service JWT (`notifications.push`
  only) from `auth POST /system/service-token` (`SERVICE_CLIENT_ID`/`SERVICE_CLIENT_SECRET`;
  ADR 20261006-scoped-service-jwt-fourth-notify-caller/0049). Service tokens are signed by better-auth's rotating key published at
  `/auth/jwks`, not by `JWT_PRIVATE_KEY`.
- `crm-api` — CRM (specs/20261101-crm): authorization-enforcing (live `/authz/resolve`, fails closed) with
  `crm:access` (read everything, edit companies/contacts/activities), entity-scoped `deal:manage`
  (403 `out_of_scope`, not 404 — deals are readable, ADR 20261101-crm-tool-shape-and-authorization) and `contact:erase`; If-Match/ETag
  on company, contact and deal writes; owner/assignee ids checked as CRM users against `auth`
  (fail closed); money only with `deal:financials` (ADR 20261101-crm-financial-visibility-permission); estimates via estimai-api with
  the caller's JWT, offers and attachments in its own EU bucket (`CRM_S3_*`, specs/20261101-crm-sales-flow); offers are contracts
  rendered from per-entity, editable templates on the entity's letterhead, numbered `NNNN/YYYY[rN]`,
  with deal PDFs appendable as annexes (specs/20261102-crm-offer-document, ADR 20261102-crm-api-reads-attachment-bytes-for-offer-annexes);
  pushes CRM notifications to notify-api as `system:crm-api`, with email notices for handovers
  (specs/20261101-crm-notifications, ADR 20261101-notify-api-resolves-email-notice-address-from-auth); verifies meetings-api's host notices (scope `host-notices.send`,
  `aud=SERVICE_AUDIENCE`) and answers its `resolve` calls as the caller (specs/20261104-meetings, ADR 20261104-meeting-host-contract-resolve-and-notices; since
  specs/20261112-time-tracking `entityType: "deal"` too, with `involved` — the owner and the technical contact — for
  hours-api, ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route, and since specs/20261112-project-hours `ownerUserId` — the deal's owner
  as a role, a non-null string on an open item and never sent to a non-reader or for a missing deal — the one fact hours-api uses to decide who sees the deal's
  per-person hours, ADR 20261126-a-record-hours-summary-is-authorised-by-the-records-owner-…); its
  `GET /system/companies` is read by projects-api behind the scope `crm.companies.read` (specs/20261103-projects, ADR 20261103-projects-api-reads-crm-companies-with-scoped-service-credential), as is `GET /system/deals`
  behind `crm.deals.read` (won deals, no money, specs/20261103-projects-handoff, ADR 20261104-projects-handoff-live-reads-between-crm-and-projects-over-service-credentials) and `GET /system/contacts` behind
  `crm.contacts.read` (a PO's referent: one minimal shape per mode, `ids` ≤ 20, ADR 20261105-handoff-take-and-purchase-order-receive-capabilities-auth-holders-listing-amends-0047); its deal page
  reads the deal's project and Bexio order id from projects-api (`GET /system/purchase-orders`, scope
  `projects.purchase-orders.read`) as `system:crm-api` and fails soft (`deliveryKnown`)
- `meetings-api` — Meetings (specs/20261104-meetings): authorization-enforcing, but content is visible by
  relationship to the record, never by role (creator / Operai participant / opted-in host reader;
  anything else 404, ADR 20261104-meetings-tool-shape-visibility-by-participation) — `selfScoped` reads need only a valid JWT and survive an `auth`
  outage, every create/generate/ask/edit is `capability(...)` live and fails closed, with
  `meetings:access` (granted to every `employee` by default, ADR 20261104-default-employee-grant-meetings-access), `template:manage` and
  `meeting:erase` (admin only, erase never reads content); audio ONLY in its own EU bucket
  (`MEETINGS_S3_*`) behind a bucket-wide 29-day lifecycle rule that is verified at startup
  (ADR 20261104-audio-retention-bucket-lifecycle-verified-at-startup); transcription by `gemini-3.8-flash` on Vertex AI (`eu`), a meeting up to 30 minutes in one request, audio
  inline, reply validated as structure (ADR 20261110-meetings-transcription-gemini-on-vertex-eu; Chirp 3 batch through a transient EU bucket kept behind
  `MEETINGS_TRANSCRIBER=chirp`, ADR 20261105-meetings-ai-providers-google-cloud-eu), longer recordings in 30-minute overlapping parts, labels joined only on text evidence
  and separable by the creator, gaps detected and marked (ADR 20261105-meetings-ai-providers-google-cloud-eu/0070/0074), and summaries/Q&A by Claude on Vertex AI (`eu` multi-region, never `global`),
  every setting Google exposes checked at startup and the rest a recorded sign-off (ADR 20261105-meetings-ai-providers-google-cloud-eu/0061); an
  in-process Postgres job runner for asked-for work, so it runs as a single replica (ADR 20261104-durable-job-runner-work-queued-state-derived);
  the THIRD reader of bucket bytes, bounded (ADR 20261104-meetings-api-reads-audio-bytes-third-reader); model output is validated structure and
  plain text only (ADR 20261104-ai-output-structured-validated-plain-text); pushes to notify-api as `system:meetings-api` (`notifications.push`)
  and notices to the host as the same principal (`host-notices.send`), ADR 20261104-meeting-host-contract-resolve-and-notices/0065, and a meeting's
  hours facts to hours-api as the same principal (`meeting-hours-notices.send`, below); for hours-api
  (specs/20261112-time-tracking, ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route) `GET /meetings?ids=` narrows the caller's own meetings (a host-only reader's is
  absent) and its FIRST `/system/*` route, `GET /system/meetings/hosts` (exactly one of `ids=`, `dealId=` or, since specs/20261112-project-hours, `projectId=`, else 422; scope
  `meetings.hosts.read`, `sub` `system:hours-api` only, `aud=SERVICE_AUDIENCE`, one identical 401), answers
  each meeting's current host as `{id, host}` and nothing else — never a title, participant or content. `dealId=` answers the meetings whose host is exactly
  `{app: "crm", entityType: "deal", entityId}` now and `projectId=` those whose host is exactly `{app: "projects", entityType: "project", entityId}` (app, entity type
  and id all matched, each host fixed in code and not read from the host registry; unpaged, the answer shape unchanged; a meeting has one host, so it is
  linked to a deal or a project, never both; ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route, amended 2026-11-26). It also OWNS the facts hours-api turns
  into automatic entries — when a meeting started, how long it lasted, its creator and its Operai participants — and pushes them as a
  versioned state through an until-delivered outbox (specs/20261112-meeting-hours, ADR
  20261124-meeting-hours-facts-pushed-by-their-owner-as-a-versioned-state-built-at-send-time-through-an-until-delivered-outbox-and-applied-by-hours-api-only-when-not-older):
  a write that changes one (recording stop, upload confirm, `prepare_audio` filling, correcting or refusing a duration, a `PATCH` of `startsAt`, a
  participants `PUT` that changes the set of Operai users, a delete) bumps `Meeting.hoursSeq` and writes a content-free `hours_notice` row and
  a `deliver_hours_notice` job in its OWN transaction (no FK to the meeting, so a `deleted` notice outlives it; a start on a later Zurich day
  also queues a second job due at 00:01 that day; a text meeting, a title-only edit or a change of externals records nothing); the job builds the
  body at SEND time from the meeting as it is then (`src/lib/meetingHoursWire.ts`, a byte-identical copy of hours-api's: no title, no
  external participant, nothing but ids, instants and a duration) and POSTs it to `HOURS_API_URL` `/system/meeting-hours/v1/notices` as
  `system:meetings-api` (scope `meeting-hours-notices.send`, `aud=SERVICE_AUDIENCE`, 5 s, no redirect). `HOURS_API_URL` is required in
  production and `http://localhost:8090` elsewhere; the channel is on only with it and the service credential, and off it records
  nothing and a queued notice is marked `failed` `disabled`. 200 settles (deletes) the row, 400/422 fails it for good (the row stays,
  `lastErrorCode` a closed code, logged `meeting_hours.notice_refused` with the meeting id and no user id), and anything else (network,
  timeout, a 401 after one retry, 404 before hours-api has the route, 5xx) retries after 30 s, 2 min, 10 min, then every 30 min until
  delivered. The migration `20261214100100_hours_notice` (after `20261214100000_hours_notice_job_kind`, which appends the job kind) also enqueues the **release backfill**: every meeting with a duration that started in
  the last 14 days (infra/README.md § Meeting hours release)
- `projects-api` — Projects (specs/20261103-projects, 026; teams, specs/20261126-teams: a project keeps only the ids of its attached teams in `project_attached_team`, never a name or member, read live from auth `GET /system/teams` as `system:projects-api` with scope `teams:read`, cache ≤ 60 s from send, unknown never shown as nobody; `onProject` = project manager, listed members, counted members of attached teams; its hosts' `assignees` may be `null`): authorization-enforcing (live `/authz/resolve`, fails closed) with
  `projects:access` (read every project, its terms and purchase order), entity-scoped `project:manage` (403
  `out_of_scope`, not 404 — records are readable, ADR 20261101-crm-tool-shape-and-authorization posture), `handoff:take` (sales, own entity; the
  to-start queue and the take), `purchase-order:receive` (ops-manager, own entity; admin unconditioned = the
  override `oversees`, via `scopeFor`, never `hasCapability`) and `purchase-order:bexio` (the Bexio order id, its
  own route, held by `accounting`; ADR 20261105-handoff-take-and-purchase-order-receive-capabilities-auth-holders-listing-amends-0047); If-Match/ETag on every write on a project, its terms or its PO,
  creates excepted (ADR 20260807-optimistic-concurrency-version-if-match-cas-amends-0004); a project has 0..1 terms and 0..1 purchase order, a PO born only from a won deal
  and never deleted (a hand-made project may carry terms, never a PO; "contract" is retired, ADR 20261105-terms-and-purchase-order-two-optional-records-of-a-project-contract-retired); no money
  anywhere; PM and team ids checked as module users against `auth` (fail closed); CRM company names via crm-api
  with its own service credential, `name: null` when the CRM cannot answer and 503 `crm_unavailable` on a write
  that must confirm a company (ADR 20261103-projects-api-reads-crm-companies-with-scoped-service-credential); ids are text cuids (ADR 20261103-projects-tool-shape-and-authorization); the to-start queue (`GET /queue`) and
  taking a deal (`POST /queue/{dealId}/project`, `handoff:take` + `project:manage` for the deal's entity) read
  the deal live from crm-api and never sync it; the take's ops-manager is chosen from auth's holders listing
  (live, fail closed) and notified after the commit through notify-api (`NOTIFY_INTERNAL_URL`, best effort); a
  fixed-price PO from a deal copies its estimate's man-days from estimai-api once and the client never sets them
  (ADR 20261104-projects-handoff-live-reads-between-crm-and-projects-over-service-credentials/0092); the PO's referent is a CRM contact id read live from crm-api, never stored or cached
  (`no-store`, ADR 20261105-handoff-take-and-purchase-order-receive-capabilities-auth-holders-listing-amends-0047); a project from a deal awaits its project manager until the ops-manager (or an admin)
  picks one; `GET /system/purchase-orders` serves crm-api behind `projects.purchase-orders.read`; answers activities-api's
  `POST /activity-host/v1/resolve` for entity type `project` (specs/20261110-activities), whose `assignees` (project manager and
  team) are also what tells hours-api who may record hours on a project (specs/20261112-time-tracking) and whose `projectManagerId` — the project
  manager alone, a required `string | null` on every open item, `null` while a project from a deal awaits one (the purchase order's ops-manager is
  deliberately not named) — is what tells hours-api who sees the project's per-person hours (specs/20261112-project-hours, AC-2.3, AC-2.7, D79), and
  meetings-api's `POST /meeting-host/v1/resolve` (a project's team are its host readers; no notices, specs/20261104-meetings A18). The terms view's
  `hourPackage` carries `currentPeriod: { from, to, ended } | null` (specs/20261112-project-hours AC-1.1–1.3, 1.9, D83), derived on read and never stored by the
  pure `packagePeriod(hourPackage, today)` (`src/terms/packagePeriod.ts`, integer calendar arithmetic) with `today` the **Europe/Zurich** day
  (`src/lib/businessDay.ts`, the rule of hours-api's `today.ts`) — yearly: period *k* is `[start + 12k months, start + 12(k+1) months − 1 day]`, each period
  on its own, a 29 February anniversary falling on 28 February in a common year; capacity: `[start, expiry]`, or `[start, today]` without an expiry, and past
  the expiry the same window stays with `ended: true`; `null` before the start date (A51) — in `termsView`/`toTermsView`, so every response carrying
  `TermsViewSchema` has it, the `POST`/`PATCH /projects/{id}/terms` answers included, and no write or `If-Match` rule changes. The same view states
  `asOf: "YYYY-MM-DD"`, the **Europe/Zurich** day it was derived for (`toTermsView`'s one `today` argument, resolved once, so the period, `ended` and every signal
  projects-ui reads from today are of one day; specs/20261112-project-hours AC-5.29, D-P7): on `GET /projects/{id}`, a project write's answer and the terms
  `POST`/`PATCH` answers, never stored, never an input (a terms body carrying it is `400 validation_failed`) and never part of the ETag; **service desk** (specs/20261221-service-desk and 20261221-service-desk-portal, ADR 20261221-a-guests-identity-lives-only-in-projects-api-and-other-services-hold-an-opaque-guest-id; migration `20261221120000_service_desk`, tables `service_desk`, `desk_guest`, `service_desk_entry`, every FK `Restrict`, `src/desk/`): a project with a client company, not `internal`, gets at most one desk, activated by a holder of `project:manage` for its entity with a default assignee chosen among the people on the project (the project manager proposed); deactivated and reactivated, never deleted; **guests** are known by an email address only, held ONLY here (`desk_guest.email`, lower-cased, unique while not erased; the name belongs to the list entry, so one guest may carry different names on different desks; a removed or erased entry stays as a row), and no other service stores a guest's address or name (one that sends to it does not keep it). Routes (`projects:access` reads, entity-scoped `project:manage` writes, 403 `out_of_scope`; `PATCH` takes `If-Match` on the desk's `version`, adding and removing a guest do not, ADR 20261103-projects-tool-shape-and-authorization, amended 2026-12-23; every answer is `Cache-Control: no-store`; a request that fails any earlier check changes nothing): `GET /projects/{id}/desk` (`DeskView` with `may.manage`, the default assignee's `onProject` and the current entries), `POST /projects/{id}/desk` (`{defaultAssigneeId}`; 409 `desk_exists`, 422 `internal_project`, 422 `assignee_not_on_project`, 503 `teams_unavailable`), `PATCH /projects/{id}/desk` (`{active?, defaultAssigneeId?, title?}`, one at least), `POST /projects/{id}/desk/guests` (`{email, name?}`, strict; it sends the access email after the commit and answers `accessEmail: sent|failed|skipped`, the add standing whatever it says, with no resend; 60 adds per person per 10 min; 422 `domain_not_allowed`, 409 `already_listed`, 409 `desk_inactive`) and `DELETE /projects/{id}/desk/guests/{guestId}` (404 `guest_not_listed`), and `GET /projects/{id}/desk/contacts[/{contactId}]` (the client company's CRM contacts to add from, `project:manage`, read live, nothing stored); every write that changes the desk bumps `version`, a guest add or removal included, and answers the version it produced in the body and as `ETag` (`{entry, version}`, `{version}`, never a re-read). A **closed or cancelled** project takes no desk change except a guest's removal and a deactivation of exactly `{active: false}` (409 `project_not_open` with `state`, decided before `version_conflict`, and again under the project-row lock so a concurrent close cannot let a write through); an add also re-checks the desk row `active` under its lock (a desk deactivated meanwhile takes no entry). An address on one of Operai's own domains is refused (`ALLOWED_SIGNUP_DOMAINS`, **required at start** and the same value as auth's, `welld.ch,welld.it` in production: exact, case-insensitive match on the part after the last `@`; the parser and matcher are a shared copy of auth's `src/signup/allowedDomains.ts`, group `allowedDomain` of `scripts/check-shared-copies.ts`; env-doctor holds the two values equal); an email is accepted only as printable ASCII, trimmed and lower-cased, so no look-alike domain gets in. A desk's **title** (`service_desk.title`, ≤ 60, null = the default: `DESK_DEFAULT_TITLE`, optional, "Service desk WellD" when unset; `src/desk/deskTitle.ts`) is what guests see on its pages and access email; the code email and `GET /portal/v1/title` always show the default. The resolve answers `related.guest` items (`{type: "guest", id, parentId, label, href: null, guest: {state: "listed" | "removed" | "erased", name, email}}`, one per asked project whose desk has an entry for the guest; `listed` = a current entry on an ACTIVE desk, `removed` = removed or the desk inactive; an id with no entry there is omitted) only for a reader of the asked projects, and answers no `related` when no project is asked. **Portal API** `/portal/v1/*` (`src/desk/portal/`, the guest's side): no Operai JWT, only an opaque 24-hour guest session cookie (`__Host-desk_session`, hash stored) opened with an emailed 8-digit code; asking for a code answers the same whether or not the address is listed; `requireGuest` / `requireDesk` read the database on every request, so removal, deactivation, erasure and sign-out take effect at once (another desk is 404 `desk_not_found`; a closed project refuses writes, 409 `project_not_open`); its own CORS, only for `DESK_PORTAL_URL`, never on the suite's routes nor the suite's on these; non-`GET` must be JSON; limits are in memory (one replica). Tickets are written on activities-api as `system:projects-api` (scope `desk-tickets.write`), to the desk's default assignee: projects-api decides who, activities-api enforces what. Production also requires `ACTIVITIES_INTERNAL_URL`, `DESK_PORTAL_URL` and the secret `DESK_CODE_PEPPER`; variables and title rules in projects-api/README.md
- `activities-api` — activities, tasks and blockers of the CRM and Projects (specs/20261110-activities): a JWKS resource
  server with **no permission catalog** — who may read or change an activity is asked of the host as the
  caller on every request (`POST /activity-host/v1/resolve` on crm-api or projects-api with the forwarded JWT,
  2 s, never cached), fails **closed** (503 `host_unavailable`), and a record the caller may not read is a 404
  identical to a nonexistent one (ADR 20261110-activities-service-access-delegated-to-host); ids are opaque text (imported CRM cuids kept unchanged, crm-api's caller-chosen ids UUID v4; ADR 20261110-caller-chosen-ids-replace-cross-service-transactions); a write that used to
  share a crm-api transaction is an idempotent call under a caller-chosen id, compensated on failure, and
  crm-api reaches `/system/v1/*` (estimate task, completion, meeting mirror, contact erase) with a scoped service
  JWT (scope `activities.write`, `sub` `system:crm-api`, `aud=SERVICE_AUDIENCE`, ADR 20261110-caller-chosen-ids-replace-cross-service-transactions); the maintenance switch
  `ACTIVITIES_MAINTENANCE=true` makes every route except `GET /health` answer 503 `maintenance` (ADR 20261110-activities-migration-write-pause);
  notifies as `system:activities-api` (`notifications.push emails.send`, bound by notify-api to the origins `crm`
  and `projects`; best effort, the write stands); a task has a rich `description` (TipTap JSON) and files —
  images inside it, attachments under it — in activities-api's OWN EU bucket `activities` (`ACTIVITIES_S3_*`,
  presigned POST/GET, images named by file id never by URL, object deleted before its row, ADR 20261113-task-description-files-in-activities-api-bucket); port 8087,
  DB `activities`; the one-off
  `scripts/import-crm-activities.ts` copies the CRM's activities in (dry run by default, found-vs-present report);
  `GET /activities?ids=` (≤ 50, a fifth "exactly one of" filter, each id's host asked as the caller, an
  unreadable id omitted exactly like a missing one) is how hours-api checks an activity pointer (specs/20261112-time-tracking);
  a task with a due date that is not done emails its assignee and participants the day before, at 08:00
  Europe/Zurich (specs/20261110-activities US-11): an in-process 15-minute tick (`src/tasks/dueReminders.ts`, off in
  tests, with `TASK_DUE_REMINDERS=off` and under maintenance) claims each reminder by a CAS on `dueReminderSentFor`
  before the push and gives it back when notify-api does not take it (ADR 20261118-assignment-reminders-in-process-scheduler-claimed-by-cas pattern);
  notification `task_due_tomorrow` (`email: true`, origin `crm` or `projects`, idempotency key per task, date and
  person) names the task, the date and the tool, never its details nor its company, deal or project;
  **tickets** (specs/20261221-service-desk, migration `20261221120000_desk_tickets`): a project task with a non-null `ticketGuestId` — the opaque id of its owner, a guest of the project's service desk (check `activity_ticket_shape`: only a `projects` project `task`) — is a **ticket**, a task in every respect. The mark is set at creation by `POST /activities` with `ticketOwnerGuestId` (1 to 64 characters, `projectId` and `type: "task"` only, else 422 `field_not_allowed`; the owner is asked of the host as the caller and must be `listed` under THAT project, else 422 `guest_not_on_desk`, a host that cannot answer is 503 `host_unavailable`) and is **immutable**: `PATCH` is strict and has no such member, and a database trigger (`activity_ticket_mark_immutable`) refuses any change. `GET /tasks` and `GET /activities` take `ticket=only`. `ActivityView.ticket` is `{ owner: { guestId, state: "listed" | "removed" | "erased" | "unknown", name, email } }`, `null` for anything that is not a ticket (a CRM activity never is); the owner's name and email are the host's answer, rendered for the request and never stored here, `unknown` when the host cannot say. `GET /activities?ids=` — the lookup hours-api and meetings-api make as the person — answers a ticket's owner as **id and state only** (`name` and `email` literally `null`, never read from the host's answer; R-D34), every other read and write answer carries both. A guest is keyed by its project (`type/parentId/id`) wherever `related` items are merged or remembered (`hosts/client.ts`, `HostSession`, `askedRelated`), so a name typed on one desk never labels a ticket of another project. **Desk tickets** (specs/20261221-service-desk-portal): `/system/v1/desk-tickets/*` (`src/system/deskTickets.routes.ts`, a ticket's list, read, `PUT` under a caller-chosen UUID, edit and files; scope `desk-tickets.write`, `sub` `system:projects-api` only) sees only the named project's tickets and never says assignee, participants, due date or blockers. A ticket opened there has **no author** (`ActivityView.author` null; a file a guest uploaded has `uploadedBy` null and `uploadedByGuest`), and its description passes the closed schema `src/files/editorDoc.ts`: a node, mark or attribute added to the `@operai/ui` editor must be added there (`operai-ui/src/rich-text/editorDoc.fixture.test.tsx` fails)
- `hours-api` — Time tracking (specs/20261112-time-tracking): **ungated** — the `hours` catalog has no `access` resource, so a
  person's own hours need only a valid JWT: every query is scoped to the verified `sub`
  and an entry that is not theirs is a 404 identical to a nonexistent one (ADR 20261112-hours-api-time-entries-own-service-hours-catalog). Two permissions, both
  unconditioned, seeded to `admin` only and in neither user-directory gate (ADR 20261104-user-directory-gate-meetings-access): `time-entry:read-all`
  (see everyone's hours) is the **oversight path** (`whose=all` or a `userId` filter, ADR 20261108-estimai-oversight-permission-amends-0036 shape) —
  resolved live from `auth GET /authz/resolve` ONLY there, a grant never remembered, 503 `authz_unavailable` on
  an `auth` outage, and a holder never writes someone else's entry (403 `owner_only`); `time-list:manage` is
  live and fails closed on every write to the categories and work types (retire and restore, never delete;
  names unique per list, case-insensitively). An entry is a duration in whole 30-minute steps (30 min–24 h) on
  one real day not in the future, never a time of day, on a project, a deal, a meeting or no entity (then with
  a category); it has one writer, its person, so no `If-Match` (ADR 20261112-hours-api-time-entries-own-service-hours-catalog) — the one other
  writer is Operai's notice route, below, which only touches an entry its person has not changed. Whether a person may record on a project
  (`assignees` of projects-api's host resolve), a deal (`involved` of crm-api's, or assignee/participant of one
  of its activities from activities-api) or a meeting (creator or participant from meetings-api) is asked of
  the owner as the caller, with the forwarded JWT, at write time and fails closed (403 `not_on_project` /
  `not_involved_in_deal`, 503 `host_unavailable`, never decided from a copy; ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route). A meeting's current
  deal or project is read live from meetings-api `GET /system/meetings/hosts` with hours-api's OWN credential (client
  `hours-api`, scope `meetings.hosts.read`, `aud=SERVICE_AUDIENCE`, pair `SERVICE_CLIENT_ID` /
  `SERVICE_CLIENT_SECRET` and `SERVICE_AUDIENCE` ≠ `AUTH_AUDIENCE`), so a fact read that way reaches a viewer only
  together with that viewer's own right to read the deal or project it names (id and name, or neither); labels follow the viewer's
  access and totals (`GET /time-entries/totals`, `groupBy` person, project, deal, category, month or day) merge
  what the viewer cannot name into one `hidden` / `unavailable` / `deal-unknown` / `project-unknown` group (ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route § 6, A1). People's names come from
  `auth POST /authz/users/identities` through a 60 s in-process cache keyed by user id, as every other caller of that
  route (ADR 20260807-live-identity-resolution-by-id-fail-soft § 3); a failed or refused answer is never cached, so
  ordinary use stays inside auth's per-person budget (plan amendment of 2026-11-18, T46). A
  `dealId` or `projectId` filter is refused 503 while meetings-api cannot say which meetings are linked, never answered low
  (AC-4.11); port 8090, DB `hours`, no object storage, sends no notification. It holds personal data about
  workers: informing employees is a go-live sign-off owned by management / HR (specs/20261112-time-tracking O3, widened by the automatic
  entries below, accepted as risk by the owner at approval, specs/20261112-meeting-hours O3).
  **Automatic entries** (specs/20261112-meeting-hours, ADR
  20261124-meeting-hours-facts-pushed-by-their-owner-as-a-versioned-state-built-at-send-time-through-an-until-delivered-outbox-and-applied-by-hours-api-only-when-not-older,
  ADR 20261124-a-system-written-time-entry-follows-its-source-fact-only-until-its-person-changes-it-and-is-never-written-again-after-the-person-removed-it):
  the only way one is written is hours-api's FIRST route that takes a **service** credential, `POST /system/meeting-hours/v1/notices` — the
  facts of a meeting as meetings-api states them now, `{ noticeId, meeting: { id, seq, facts: null | { startsAt, durationMs | null, creatorId,
  participantIds } } }`, strict (any other key, a `title` included, is 400 `invalid_request` and nothing is written; the schema is
  `src/lib/meetingHoursWire.ts`, byte-identical to meetings-api's, `mise run shared:check`). Its guard is the shared
  `src/auth/systemAuth.middleware.ts`: RS256 via `AUTH_JWKS_URL`, `aud=SERVICE_AUDIENCE` (the audience hours-api shows to meetings-api, which
  it now also VERIFIES), scope `meeting-hours-notices.send`, `sub` `system:meetings-api` only, one identical 401 for every failure (a user JWT of any
  role included) decided BEFORE the body, attached per route and mounted BEFORE `jwtMiddleware` (mounted after it a service JWT is a 401).
  `apply()` is one transaction under a row lock on `meeting_hours_meeting`, with no outbound call and no notification: an older `seq` than
  the one applied changes nothing (`{ applied: false }`), an equal one is applied again; the meeting's UNTOUCHED entries (`followsMeeting`)
  are made to match — one entry for the creator and for each Operai participant, on the meeting's Europe/Zurich day, for the duration rounded to
  the nearest 30 minutes (a half step up, 30 min to 24 h); nobody when the duration is unknown or 0, the day is before
  `meeting_hours_release.since` (the Zurich date hours-api's migration ran: the release day, never configuration) or after today — and
  an entry its person changed is never touched (any saved `PATCH` clears `followsMeeting`; the `AND "followsMeeting"` of apply's writes is the CAS
  against a concurrent one), one its person deleted is never written again (`meeting_hours_block` `deleted`, in the DELETE's own transaction),
  nor one for a person who already had an entry on the meeting (`had_entry`). `time_entry` gains `origin` (`person` | `meeting`),
  `sourceMeetingId` and `followsMeeting`, with one automatic entry per (user, meeting) by a partial unique index; only `origin` reaches
  the client (`TimeEntryView`), and hours-ui shows the mark "From meeting" from it only while the entry is on a meeting
  (`origin === 'meeting' && on.type === 'meeting'`, `showsFromMeetingMark`); a person's edit never writes `origin`, so it stays `meeting` after
  any change, a move to a project included (the delete confirmation's sentence reads it, AC-2.7). A `person` and a `meeting` entry count alike in every list, total, filter,
  export and deal figure. The note of an automatic entry is empty and nothing of a meeting's content is copied. Logs `meeting_hours.applied`
  with counts, never a user id.
  **A record's hours** (specs/20261112-project-hours, ADR
  20261126-a-record-hours-summary-is-authorised-by-the-records-owner-as-the-reader-and-its-per-person-part-by-a-role-the-owner-states, which amends
  ADR 20261112-hours-api-time-entries-own-service-hours-catalog; ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route, amended 2026-11-26):
  the **hours on a project** are the entries on the project itself plus the entries on the meetings meetings-api says are linked to it NOW, whoever
  recorded them (`projectCondition` in `src/entries/filters.ts`, beside `dealCondition`; the link is read live from `GET /system/meetings/hosts?projectId=`
  with hours-api's own credential and never stored on the entry, so a relink moves the hours at the next read). The `projectId` filter of `GET /time-entries` and
  `GET /time-entries/totals` means these; a list cursor carries the linked set's key (hashed over a `project:` prefix, so a deal's cursor is never a project's)
  and answers 409 `project_meetings_changed` when the set changed between pages (as `deal_meetings_changed`), and a filtered read is 503 `host_unavailable`
  while meetings-api cannot say, nothing partial. `groupBy=project` puts a linked meeting's entries under its project when the viewer reads it, under `hidden` /
  `unavailable` when not, under **`project-unknown`** when the hosts read failed and under `none` when the meeting is linked to no project (tail order hidden,
  unavailable, project-unknown, none); a meeting entry's `on.project` (`MeetingProject`; `OnSchema` stays strict) is `linked` `visible` `{id, label, href}` only for a viewer who
  reads that project, `linked` `hidden`|`unavailable` with no id, label or href otherwise, `none` or `unknown`, and `unavailable` may carry `"meeting-projects"`
  (an entry list names it together with `meeting-deals`, a by-project totals read only its own; at most one of `on.deal` and `on.project` is linked). **`GET /time-entries/summary?projectId=|dealId=`**
  (`src/summary/`; a strict query: exactly one of the two, `windowFrom` and `windowTo` both or neither and only with `projectId`) is a third read of
  hours, beside a person's own and everyone's (`time-entry:read-all`): for **whoever the record's owner says may read it**, asked as the caller with the forwarded
  JWT on every request (projects-api's or crm-api's resolve; `reader: false`, a missing record and an unreadable one are ONE 404 `not_found`, the owner or
  meetings-api not answering is 503 `host_unavailable`, a figure is never shown low). It answers `{ on, totalMinutes, windowMinutes, byWorkType, byPerson,
  unavailable }` and nothing else — no entry, note, meeting id or title, activity subject or amount (a key-set test pins it) — with `Cache-Control: no-store`.
  `totalMinutes` is all time and the sum of `byWorkType` (a `none` group for entries without a work type, meeting entries included) and, when present, of
  `byPerson`; only `windowMinutes` is windowed (the days of `windowFrom`..`windowTo`, both included; `null` without a window); all of it is one RepeatableRead snapshot. `byPerson` is
  present only when `projectManagerId === sub` (projects-api's resolve; `null` while a project awaits its manager, whose purchase order's ops-manager is not
  asked about), `ownerUserId === sub` (crm-api's) or the caller holds `time-entry:read-all` (asked live of `auth` only for a caller who is neither: refusals
  remembered 30 s, a grant never), and `null` otherwise — and `null` with `"authz"` in `unavailable` when `auth` cannot say, never shown on a guess; an owner
  that predates those members is read as nobody's, never as a grant. It is a read: no write route comes with it (`src/matrix.test.ts` pins the inventory).
- `social-api` — Postforge (specs/20261222-postforge): a JWKS resource server (`AUTH_JWKS_URL`, `AUTH_ISSUER`, `AUTH_AUDIENCE`) that resolves `social:access` live from `auth GET /authz/resolve` as the caller on every
  request and fails **closed** (403 `forbidden`, 503 `authz_unavailable`, never an allow), and needs `account:manage` for every write on a brand, an account or a connection (403 `account_manage_required`); the check
  runs before any record is looked up. It calls no other Operai service, holds no service client and serves no `/system/*` route. **Connect** is Instagram API with Instagram Login in development mode: `POST /v1/connections`
  makes a single-use, person-bound, 10-minute state and answers the authorize URL built from configuration only (scopes exactly `instagram_business_basic` and `instagram_business_manage_insights`), the signed-in person
  completes it on the shell route `/social/connect/instagram` with `POST /v1/connections/complete`, the state is consumed before any token call, and a Reconnect answered as another Instagram account is 409
  `account_mismatch` naming the expected username (ADR 20261222-a-third-party-account-is-connected-…). The token is encrypted with AES-256-GCM under `SOCIAL_TOKEN_KEYS` (`<version>:<base64 of 32 bytes>[,…]`, the highest
  version current, required: missing or malformed stops the start naming the variable, never a value; additional authenticated data = account and key version), lives in a `Secret` wrapper whose `reveal()` has two call
  sites and is never an answer, a log line, an error body or a URL a log can read; a credential under an unconfigured key version reads `disconnected` / `key_unavailable` (ADR 20261222-a-third-party-credential-…). The
  Instagram client (`src/instagram/`, Graph API **v27.0**) uses constant hosts, `redirect: "error"`, 10 s per call, a 1 MiB answer cap, and lets no foreign message escape; `INSTAGRAM_APP_ID` / `_APP_SECRET` / `_REDIRECT_URI`
  are all or none (none = Connect off, 503 `oauth_not_configured`), `SOCIAL_INSTAGRAM_MODE=fake` (a loopback fake server) is refused in production. The **sync** is an in-process hourly tick claimed by one statement
  moving the account's `nextSyncAt` and fenced by a lease on every data write, so a second instance cannot double a run; media older than 60 days are no longer read; a token is refreshed after 7 days; the exchange-rate rule
  of fetching on demand does not apply to observations the source deletes (ADR 20261222-an-external-observation-…). Thumbnails are copied once from an allowlisted `*.cdninstagram.com` / `*.fbcdn.net` host into its OWN
  private EU bucket (`SOCIAL_S3_*`, residency checked at start), unparsed, and served only by a 15-minute presigned GET (ADR 20261222-social-api-copies-a-third-party-cdn-thumbnail-…); the browser never contacts Meta
  for data. The Metrics figures (period, rates, change, peers) are computed by the service, never in the browser. A platform is a value of `social_account.platform` and a measurement a snapshot keyed by the platform's own
  metric names (ADR 20261222-social-accounts-are-platform-neutral-…). Port 8091, DB `social`; `SOCIAL_SYNC=off` stops the tick. It holds data about a company's own public accounts and captions that may name people (D14,
  accepted by the owner); the Meta app stays in development mode (testers only).
- `notify-api` — notification persistence + ticket-authed SSE stream (ADR 20260713-sse-stream-auth-short-lived-ticket); pinned to a
  single production instance (in-process ticket store + fan-out); email channel via Resend;
  internal `/system/emails` (scope `emails.send`) + `/system/notifications` (scope
  `notifications.push`), each behind a scoped service JWT verified via `auth`'s JWKS with
  `aud=SERVICE_AUDIENCE`; every caller authenticates as itself (`auth` mints its own in
  process, ADR 20261013-auth-mints-own-service-credential-in-process; `refund-api`, `estimai-api`, `inventory-api`, `crm-api`, `meetings-api`, `projects-api` and
  `activities-api` via the service-token endpoint; `system:projects-api` may raise `projects` notifications only,
  specs/20261103-projects-handoff) and the shared `X-Internal-Token` is refused (ADR 20261013-all-notify-callers-scoped-credentials-shared-token-retired); for an
  `email: true` notification it looks the recipient's address up in `auth`
  (`POST /system/users/contact`, as `system:notify-api`, ADR 20261101-notify-api-resolves-email-notice-address-from-auth); a principal raises only the origins it is
  bound to (`system:crm-api` → `crm`, `system:activities-api` → `crm` and `projects`,
  `system:projects-api` → `projects`); two guest templates, `desk_access` and `desk_sign_in_code` (`system:projects-api` only, `to` only, the address not kept, the link built from notify-api's own optional `DESK_PORTAL_URL` — absent, they are `skipped`; English only, under the desk's title and no Operai branding); a **Web Push channel**
  (specs/20261111-push-notifications, ADR 20261111-web-push-encrypted-payloads-not-fcm/0085): standard Web Push with encrypted payloads (no FCM), sent after the in-app row is
  stored, best effort, one row per browser in `push_device`; user-JWT routes `GET /push/config`,
  `PUT`/`GET /push/devices` and `DELETE /push/devices/{id}` scoped to `sub`; a recipient `auth` reports inactive
  loses their devices, an unanswered check sends nothing; the liveness answer `active` is remembered 30 s per user (single flight, ADR 20261112-push-liveness-answer-reused-30-seconds) and sends go through a bounded pool (16 concurrent, 1 000 queued, 100 per recipient), a full queue dropping the push. Env: `PUSH_ENABLED` (literal `true`, default off, needs
  the email-notice group too), `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`/`VAPID_SUBJECT`, `PUSH_EXCLUDED_ORIGINS`;
  rotating the keys invalidates every subscription (infra/README.md § Push notifications). The shell serves
  `/push-sw.js` and shows nothing while an Operai tab is visible, except on Safari, which always shows
- `refund-api` — the suite's authorization-enforcing resource server: resolves the caller's
  live permissions from `auth GET /authz/resolve` on every request, fails **closed** on an
  `auth` outage (ADR 20260716-refund-api-authorization-enforcing-resource-server); entity-scoped ABAC (ADR 20260716-entity-scoped-abac-refund-api); EU-region S3-compatible object
  storage for receipts, reached only via presigned URLs (ADR 20260716-eu-object-storage-refund-attachments); DB-level append-only
  audit/rate/settings tables (ADR 20260716-immutable-financial-audit-trail-refund/0024/0027); WellD CH lines carry an accounting
  classification (an account; the VAT code is optional and never pre-set), a receipt number and a CHF amount, and a batch has an Excel (XLSX) journal export for accounting (specs/20261118-refund-accounting-export,
  the 20261118 ADRs at the end of this file). Approvals answer 409 `accounting_release_pending` until `bun run accounting:release` has run
  once against the refund database, with the register export and the pairing file accounting confirmed (`--register`, `--pairing`; without them the real run writes nothing, exit 5; the 2026 numbering continues the paper register); the e2e global setup runs it (see § Running locally, e2e). Since specs/20261119-accounting the ledger
  accounts, VAT codes and monthly rates are **not** Refund's: it reads them live from `accounting-api` as `system:refund-api`
  (`ACCOUNTING_INTERNAL_URL`, required at startup, scope `accounting.reference.read` in auth's `SERVICE_CLIENTS` (plus `users.contact` only for the production release window, removed after it, T84), one 10 s deadline per operation, no cache),
  answers 503 `accounting_unavailable` when it cannot read them rather than guess, and approves, classifies and exports from the **copy** each line carries
  (ADR 20261119-accounting-reference-data-belongs-to-accounting-api-…, ADR 20261119-on-demand-outbound-work-…)
- `accounting-api` — the owner of the accounting reference data (specs/20261119-accounting): a JWKS resource server (`AUTH_JWKS_URL`, `AUTH_ISSUER`,
  `AUTH_AUDIENCE`) that resolves the caller's `accounting:read` / `accounting:manage` live from `auth GET /authz/resolve` and fails **closed** on an `auth`
  outage; `manage` includes `read`; both carry the `entity` condition, so a manager of WellD CH only sees and changes WellD CH, and a request for an entity the
  caller does not cover is a 404. Its service read (`/system/v1/*`) takes only a scoped service JWT, never a user token: `aud=SERVICE_AUDIENCE` (required, different from
  `AUTH_AUDIENCE`), scope `accounting.reference.read`, `sub` allowlisted to `system:refund-api`, GET only, `Cache-Control: no-store`. Fetches the monthly rates on demand
  from the one fixed BAZG host, the channel of the AFC/ESTV's monthly average rates for VAT (`ACCOUNTING_FX_SOURCE=bazg`, default; `off` makes no outbound call and records every attempt as `disabled`, for the e2e and offline dev;
  the host is a constant, never configuration), on a budget of 6 s inside refund-api's 10 s. Port 8089, DB `accounting`; the one-off `bun run seed:welld-ch`
  loads WellD CH's signed-off list (19 accounts, 6 VAT codes) and is optional (accounting may type it in the app)

---

## Estimation model

All computation lives in `estimai-ui/src/hooks/useEstimator.ts`. Do not duplicate
logic in components.

### Calculation chain (per release)

```
PERT              = (O + 4 × ML + P) / 6
Expected          = PERT + Risk Buffer
Individual M/D    = Σ Expected (for release) + QA Deploy + QA Test + PM overhead
Planning Days     = FTE × (Individual / Sprint Duration) / 8
Total Baseline    = Individual + Planning
Elapsed Days      = ROUND(Baseline × (1 − Parallelism × (FTE−1) / FTE))
Total Man/Days    = Elapsed × FTE
Elapsed Months    = Elapsed / Working Days per Month

AI-assisted M/D   = Expected × (1 − AI Productivity Gain)   [per activity, falls back to global]
AI-assisted Elapsed = same chain applied to AI-assisted individual sum
Total M/D (AI)    = AI-assisted Elapsed × FTE
AI Cost           = AI Cost Coefficient × FTE × Elapsed Days

Best Case         = full chain using Optimistic estimates
Worst Case        = full chain using Pessimistic estimates
```

### Model parameters and defaults

| Parameter | Default | Notes |
|---|---|---|
| Parallelism factor | 0.70 | % of work runnable in parallel |
| Sprint duration | 10 days | Drives planning overhead |
| Working days / month | 20 | Elapsed → months conversion |
| QA Deploy / release | 0 days | Fixed cost per release |
| QA Test / release | 0 days | Fixed cost per release |
| PM overhead / release | 0 days | Fixed cost per release |
| AI cost coefficient | 10 | €/$ per FTE per elapsed day |
| AI productivity gain | 0.30 | 30% effort reduction with AI tools |

### PERT derivation when only ML is given
```
Optimistic  = ML × 0.75
Pessimistic = ML × 1.60
```

### Important: PERT is never used directly in Summary
PERT is an intermediate value in the Detail table. Summary always SUMIFs on
`Expected` (= PERT + Risk Buffer), `Optimistic`, or `Pessimistic` — never on
PERT directly.

---

## Domain language

Use these terms consistently in code, API contracts, and UI copy.

### EstimAI

| Term | Meaning |
|---|---|
| `estimate` | A top-level estimation document (project + releases + activities) |
| `release` | A delivery milestone, has a name and FTE count |
| `activity` | A single unit of work, belongs to an epic and a release |
| `epic` | A feature group containing multiple activities (embedded on the activity, not a table) |
| `profile` | Specialist role required for an activity (e.g. Backend Dev, Designer) |
| `expected` | PERT + risk buffer — the primary effort figure per activity |
| `elapsed` | Calendar days for a release (after parallelism adjustment) |
| `man_days` | Total person-days (elapsed × FTE) |
| `ai_gain` | Fractional productivity improvement from AI tools (0.0–1.0) |
| `ai_cost_coef` | Cost per FTE per elapsed day for AI tooling |
| `collaborator` | A per-record grant on one estimate — `viewer` or `editor`, never `owner` |
| `oversight` | Read-only access to an estimate through the `estimate:read-all` permission, with no owner/collaborator relationship; a wire value only, never stored (ADR 20261108-estimai-oversight-permission-amends-0036) |
| `closed` | An estimate closed by its owner or an editor: read-only until reopened, and listed under **Closed** instead of the default **Open** list (archive and close are one status, specs/20261108-estimate-list-oversight) |

### Refund (Rimborsi)

| Term | Meaning |
|---|---|
| `request` | One employee's reimbursement claim — the unit of review, decision and audit |
| `line` | A single expense on a request: `type`, `entity`, `currency`, amount (and `km` iff `travel_km`) |
| `status` | `draft` → `submitted` → `approved`/`rejected` → `paid` (terminal, ADR 20260719-refund-batch-paid-lifecycle-extension) |
| `entity` | The wellD legal entity a line belongs to — `welld_it` \| `welld_ch`; drives ABAC scope (ADR 20260716-entity-scoped-abac-refund-api) |
| `batch` | A monthly payout compilation of approved requests — `compiled` \| `paid` \| `discarded` |
| `mileage rate` | Per-entity, effective-dated €/km series; a `travel_km` line snapshots it at submit (ADR 20260720-mileage-rate-model-snapshot-admin-ui-composition) |
| `line rejection` | A reviewer refuses ONE line of a `submitted` request, with a required reason: approved total 0, restorable until the request is decided, cleared on withdraw; a request whose every line is rejected cannot be approved (specs/20260716-refund-service, 2026-11-10) |
| `ledger account` | One account of WellD CH's chart of accounts a line is booked to (`5905`, `2620.1`), **kept in Accounting** (added, deactivated and reactivated there by an accounting manager, never edited or deleted); a line keeps a copy of the number and name it was classified with (ADR 20261118 classification, specs/20261119-accounting) |
| `VAT code` | A code with one fixed rate (`IPM81` = 8.1 %; the signed-off six are `IPM81`, `IPM77`, `IP00`, `BZM81`, `IPM26`, `IPM38`), **kept in Accounting** with the same lifecycle as a ledger account; the rate is never edited, a new rate is a new code. **Optional on a line and never pre-set**: nothing defaults it, a line without one is approved, released and exported like any other, and the VAT amount exists only with a code; a line keeps a copy of the code and rate when one is set |
| `classification` | The ledger account (required) and the optional VAT code of a WellD CH line: the account is the live default of its expense type until approval, the VAT code only what was set by hand, frozen in the approval transaction as a copy, changed afterwards only with `request:reclassify` and never once the request is paid; WellD Italia lines have none. The options offered are Accounting's active WellD CH entries; when Accounting cannot be read, a change or approval is refused, never guessed |
| `expense type` | One of the 14 fixed types of a line (the paper form's, plus `travel_flight` and `travel_taxi`; `representation_meals` is labelled "Meals with clients" / "Pranzi/cene con clienti"); each has a default ledger account in Settings (account only), `representation_gifts` has none |
| `receipt number` | `MC26/014`: the employee's receipt code, or else two initials (see `receipt code`), the year of the expense date, a running number per employee and year, issued when the request is approved, never reused or changed (ADR 20261118 receipt numbers); a pre-release line may instead carry its **imported number** (below) |
| `monthly average rate` | CHF for 1 unit of EUR, USD or GBP in a completed month, **kept in Accounting**: from the AFC/ESTV's monthly average rates for VAT (the "XML-File" the BAZG serves; the id `bazg` names the channel) fetched on demand or typed by an accounting manager; a fetched rate is recorded once, a correction is an appended row that wins (ADR 20261118 exchange rates); a line keeps a copy of the rate and its month |
| `accounting export` | The XLSX journal workbook (`Date, Description, Debit, Credit, Amount, Currency, Tax, Note`; one row per approved WellD CH line, `FORMAT_VERSION` 2, deterministic bytes from an in-repo writer, text never a formula) of a compiled or paid batch, generated on request and never stored, every download logged; refused with 409 while a rate, a classification or a number is missing; needs `request:review` with a scope covering `welld_ch` |
| `accounting release` | The one-off `bun run accounting:release` after refund-api is deployed: reads Accounting first (exits 2 and writes nothing when it cannot), seeds Refund's 14 type default accounts from `--defaults <json>` where nothing exists (no VAT default, no designation; it creates no catalog: the list is loaded in Accounting by `seed:welld-ch`), loads the **2026 numbering baseline** from `--offsets <csv>` (**required**: without it nothing is written and it exits 3; a header-only file says "no employee has a hand-issued number"), numbers the legacy WellD CH lines by expense date, writes the marker that lets approvals through; idempotent, `--dry-run` first |
| `2026 baseline` | The last receipt number each employee issued by hand in the paper register for 2026, supplied by email address at release (since specs/20261124 it is the maximum of the optional `--offsets` list, the register export and the imported numbers; `receipt-baseline:from-register` is no longer part of the release): the first 2026 number Refund issues is that sequence plus one (`MC26/082` after 81). Only 2026 is continued; 2027 starts at `001` (ADR 20261118 receipt numbers) |
| `pre-release line` | A WellD CH expense line that exists when the accounting release runs; it is numbered once, by the release, either with the paper number it was already given (`paper`) or with the next number of its employee (`new`) |
| `register export` | Accounting's paper register for 2026 (`Recap_RS_2026.xlsx`, sheet `2026`, four columns read by header), taken on release day and kept **outside any git worktree**; the release input read by `--register`. Names people |
| `pairing file` | The CSV the release proposes (`--propose`, written `O_EXCL`, mode 0600) and accounting decides: which worker is which employee, which line takes which register row (`paper` + number, `new`, or `split` + group), what is excluded or acknowledged; every `worker`, `line` and `row` record must be `confirmed` before the real run (`--pairing`). Kept outside any git worktree; archived by accounting outside Operai, then deleted locally |
| `imported number` | The register's paper number a `paper` line keeps, stored as written (trimmed, upper-cased) with its year and sequence; it never comes from the counter and is unique per (employee, year, sequence, split part) |
| `receipt code` | Two or three ASCII letters per employee (`receipt-code:manage`, Refund → Settings → Receipt codes, unique, with an append-only history) that replace the derived initials for **new** numbers only; set by accounting before the real run |
| `prefix` | The letters before the year in a receipt number: the employee's receipt code, else the derived initials. Two employees sharing a prefix is flagged in Settings; at the release a `new` number for an employee who shares one and has no code exits 9 |
| `copy` | The values Refund records on a line when it classifies or approves it: ledger account number and name, VAT code and rate and, for a foreign-currency line, the exchange rate with its month. A copy never changes when Accounting changes; the CHF and VAT amounts and the export are computed from it (specs/20261119-accounting) |
| `rate pending` | An approved WellD CH line in a currency other than CHF whose month had no rate in effect at approval, so no rate is copied yet; it is copied at the first successful export, which is refused with the missing rate named until then |
| `Manage includes Read` | Whoever may manage Accounting's data may also read it: `accounting:manage` covers every entity `accounting:read` would (see Accounting below). Refund shows its Accounting links and rate links by this rule (`viewer.canOpenAccountingRates`) |

Money is always integer minor units (cents); mileage rates are integer micros (ADR 20260720-mileage-rate-money-precision-integer-micros).

### Accounting (specs/20261119-accounting)

| Term | Meaning |
|---|---|
| `Accounting` | The suite module (capital A) that keeps the accounting reference data and shows it in its own app. Lower-case "accounting" keeps its Refund meaning: the team and role that review and classify expenses |
| `reference data` | The ledger accounts, VAT codes and monthly average exchange rates kept in Accounting |
| `entity` | A legal entity of the group (`welld_ch`, `welld_it`) with an **own currency** (CHF, EUR). Accounts and VAT codes belong to exactly one entity and are identified by number or code **within it**: the same number in two entities is two accounts; Refund and every other consumer refer to them by this natural key, never by an id |
| `active` / `deactivated` | Whether an entry is offered for new use. A deactivated entry stays in the lists, with its history, and can be reactivated; there is no edit and no delete (a VAT code's rate never changes) |
| `option` | An active entry offered to a person who has to choose one |
| `monthly average rate` | The average rate of a foreign currency to the entity's own currency for one calendar month; for WellD CH: EUR, USD, GBP to CHF. The **rate in effect** is the latest correction, else the fetched rate. WellD Italia has no official source yet (an empty state, not an error) |
| `published` | A month's rate counts as published from the 5th day of the following month (Europe/Zurich), because the source answers provisional values before that; earlier it is shown as missing and not fetched |
| `Accounting read` / `Accounting manage` | The two capabilities, `accounting:read` and `accounting:manage`, each grantable with the entity condition. **Manage includes Read.** There is no `accounting:access`: the tool appears for a person whose `read` or `manage` covers at least one entity (`apps ∋ accounting`, derived in `/authz/me`); `admin` holds both unconditioned, the `accounting` role both for WellD CH |
| `accounting manager` / `accounting reader` | A person who holds Accounting manage for an entity / read but not manage |
| `consumer` | A module that reads Accounting's data: Refund, the only one for now; it reads live as `system:<service>` with scope `accounting.reference.read` and keeps a copy of what it books (see Refund: `copy`) |
| `unreachable` | Accounting does not answer in time, answers with an error, or answers with something the consumer cannot read: the consumer refuses the operation (`503 accounting_unavailable`) instead of deciding from a stale guess |

### Identity & authorization (auth)

| Term | Meaning |
|---|---|
| `permission` | A `(resource, action)` pair from the per-app catalog, e.g. `request:approve` |
| `role` | A named bundle of permissions, optionally attribute-conditioned |
| `department` | An org grouping used to assign roles in bulk |
| `access` | The `(appId, "access")` permission that gates whether a tool appears at all |
| `perm_epoch` | JWT claim bumped on any grant change — forces live permission re-resolution (ADR 20260713-authz-hand-rolled-rbac-abac-epoch-claims) |
| `invitation` | A pending email-matched grant; `expired` is derived on read, never written (ADR 20260714-invitation-lifecycle-derived-expiry-state) |
| `service client` | A non-user principal in `auth`'s `SERVICE_CLIENTS` that mints a scoped service JWT (`sub="system:<id>"`, `aud=SERVICE_AUDIENCE`, scope `notifications.push`, `emails.send`, `users.contact`, `host-notices.send`, `estimate-notices.send`, `deal-link-notices.send`, `crm.companies.read`, `accounting.reference.read`, `activities.write`, `teams:read`, `meetings.hosts.read`, `meeting-hours-notices.send` and/or `desk-tickets.write`); today `refund-api` (also `accounting.reference.read`, for accounting-api's `/system/v1/*`), `estimai-api`, `inventory-api`, `crm-api` (also `activities.write`, for activities-api's `/system/v1/*`), `meetings-api` (`notifications.push host-notices.send users.status.read task-meetings.write meeting-hours-notices.send`, the last for hours-api's `POST /system/meeting-hours/v1/notices`, whose `sub` allowlist names `system:meetings-api`; specs/20261112-meeting-hours), `notify-api`, `projects-api` (also `teams:read`, for auth's `GET /system/teams`; and `emails.send desk-tickets.write` for the desk's guest emails and tickets, specs/20261221-service-desk-portal; a person adds a new scope to production `SERVICE_CLIENTS` only after the auth that knows it is live), `activities-api` (`notifications.push emails.send`) and `hours-api` (`meetings.hosts.read` only — it reads which deal or project a meeting is linked to, and which meetings are linked to a deal or a project (specs/20261112-project-hours), from meetings-api's `GET /system/meetings/hosts`, whose `sub` allowlist names `system:hours-api`; every other owner it asks as the caller, ADR 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route) (`auth` mints its own in process and may not be a client, ADR 20261013-auth-mints-own-service-credential-in-process/0049); `auth` limits each client to 300 tokens and 600 contact lookups per 10 min, counted per verified service, with one per-address count of 20 invalid credentials (ADR 20261112-system-endpoints-limited-per-verified-service) |

### Inventory (specs/20261006-hardware-inventory)

The authoritative glossary is `specs/20261006-hardware-inventory/spec.md` § Domain language.

| Term | Meaning |
|---|---|
| `asset` | One physical hardware unit owned by one `entity` — never a quantity (13 monitors = 13 assets) |
| `holder` | The Operai account an asset is assigned to, or the **office** it is in (never both); no holder = company stock |
| `office` | A wellD place holding assets (CH - Agno, CH - Lugano, YoRoom - Milano at launch), managed by inventory managers, archived never deleted; assigning to it is immediate; its entity is information only (US-14) |
| `status` | `ordered` · `in_stock` · `assigned` · `in_repair` · `lost` (still on the books) · `disposed` (off the books) |
| `assignment` | `pending` until the employee confirms receipt, then `confirmed`/`declined`/`cancelled` |
| `depreciation rule` | Per-entity, effective-dated parameters (life, first-year share, threshold, residual); resolved on read (ADR 20261006-depreciation-derived-on-read-closed-years-snapshotted) |
| `fiscal year` | Calendar year per entity, `open` or `closed`; closing is irreversible and snapshots the figures |
| `roll-forward` | Opening book value − disposals + purchases − depreciation = closing book value |

Capabilities: `inventory manager` = `asset:manage`, `hardware accountant` = `ledger:manage`.

### Meetings (specs/20261104-meetings)

The authoritative glossary is `specs/20261104-meetings/spec.md` § Domain language.

| Term | Meaning |
|---|---|
| `meeting` | One conversation captured in Operai: metadata, one source, a transcript, any number of summaries, and each participant's private Q&A history |
| `creator` | The one Operai user who created the meeting; a meeting whose creator is deactivated is frozen, not orphaned |
| `participant` | An Operai participant (an active account) or an external participant (a name, never an account) |
| `host` | An Operai app that lists and starts meetings about its own records (CRM, entity type `deal`; Projects, entity type `project`, since 2026-11-23: a meeting started from a project task is linked to its project, specs/20261104-meetings A18); a host reference is `{app, entityType, entityId}`, at most one per meeting |
| `host notice` | The content-free message (id, event, creator, per-meeting `seq`) a host that opted in receives when a linked meeting is linked, changed, relinked, unlinked or deleted (ADR 20261104-meeting-host-contract-resolve-and-notices) |
| `source` | `recorded` (browser), `uploaded` (a file) or `text` (typed/pasted) — exactly one per meeting |
| `audio` | The only thing in the bucket; kept until 29 days after creation, then deleted by the bucket's lifecycle rule (ADR 20261104-audio-retention-bucket-lifecycle-verified-at-startup) |
| `folder` | One person's own grouping of the meetings they see: one level, a meeting in at most one folder per person, never seen by anyone else (ADR 20261113-personal-meeting-folders) |
| `attachment` | A file or link a person added to a meeting (agenda, slides, notes); seen by everyone who can open it, read by the AI as background, never as evidence; a file is deleted 29 days after upload, a link is never opened (ADR 20261117-meeting-attachments-in-the-audio-bucket-forwarded-unparsed) |

### Activities (specs/20261110-activities)

The authoritative glossary is `.claude/context/glossary.md` § Activities.

| Term | Meaning |
|---|---|
| `activity` | Something that happened or must happen about a client relationship or a project, recorded by an Operai user; `pre_sales` or `operational` |
| `pre-sales activity` | An activity about a CRM company (optionally one of its contacts and deals): a note, call, meeting, email or task |
| `operational activity` | An activity about a project; only tasks |
| `task` | An activity someone must do: exactly one assignee, an optional due date, open until done; pre-sales or operational |
| `host` | The Operai app whose record an activity is about (`crm` → company, `projects` → project); it alone decides who may read or change the activity, via `POST /activity-host/v1/resolve` (ADR 20261110-activities-service-access-delegated-to-host) |
| `My tasks` | The tasks assigned to the caller or in which the caller takes part. The CRM shows only pre-sales ones; Projects shows both, pre-sales ones badged |
| `maintenance` | The switch (`ACTIVITIES_MAINTENANCE`) that makes activities-api refuse everything but `/health` while the CRM's activities are copied in (ADR 20261110-activities-migration-write-pause) |

### Teams (specs/20261126-teams)

The authoritative glossary is `.claude/context/glossary.md` § Teams.

| Term | Meaning |
|---|---|
| `team` | A named group of Operai users managed in Admin (archived, never deleted); it grants no permission and is not a `department` |
| `attached team` | A team a project manager attached to one project; projects-api keeps only the team id, members are read live from auth |
| `on the project` | The project manager, a listed member, or a counted member of an attached team (active, holds Projects access) |

### Service desk (specs/20261221-service-desk, 20261221-service-desk-portal)

The authoritative glossary is `.claude/context/glossary.md` § Service desk.

| Term | Meaning |
|---|---|
| `service desk` (`desk`) | What a project with a client company gets when someone who manages it activates it: a list of client email addresses let in, a default assignee and the project's tickets; at most one per project, deactivated and reactivated, never deleted |
| `guest` | A person outside wellD known only by an email address on a desk's list; never an Operai account; one email is one guest, whatever the number of desks listing it; held only by projects-api, other services keep an opaque guest id (ADR 20261221-a-guests-identity-lives-only-in-projects-api-and-other-services-hold-an-opaque-guest-id) |
| `list entry` | One email address on a desk's list with an optional name; the name belongs to that desk's entry; removed entries stay as rows |
| `ticket` | A project task with the external mark (`ticketGuestId`), set at creation and never changed; a task in every respect (board, states, one assignee); a task without the mark is an `internal task` |
| `ticket owner` | The guest who opened a ticket, or on whose behalf it was opened; shown in the task's drawer with the host's word on them: listed, removed, erased or unknown |
| `default assignee` | The person on the project to whom a desk assigns every ticket a guest or an application opens; may leave the project, then shown as no longer on it |
| `portal` | The guest's pages (desks, a desk's tickets, one ticket), the app `desk-portal`; never Operai's own screens |
| `title` (of a desk) / `default title` | The name guests see on the portal and its emails: the desk's own, else the default ("Service desk WellD" unless the deployment sets another); never translated |
| `desk name` | The project's name, as guests see it |
| `sign-in code` / `guest session` | The 8-digit code emailed to a guest (10 minutes, once, 5 wrong attempts) and the 24-hour session it opens; never an Operai session |
| `former guest` / `declared file` | What a ticket shows as owner once its guest is erased / a file named when a ticket is opened and uploaded after, accepted for 1 hour whatever the ticket's state |

### Time tracking (specs/20261112-time-tracking)

The authoritative glossary is `.claude/context/glossary.md` § Time tracking.

| Term | Meaning |
|---|---|
| `time entry` | One person's own declaration — or, for a meeting, one Operai recorded for them (an `automatic entry`) — that they spent a duration, on one day, on one thing — a project, a deal, a meeting, or no entity (then with a category); whole 30-minute steps (30 min–24 h), never a time of day. Not an activity, but may point at one (`activityId`, only on a project or a deal) |
| `automatic entry` | A time entry Operai records for a person on a Meetings meeting they created or took part in (creator and Operai participants with an active account, never external participants), on the meeting's Europe/Zurich day for its duration rounded to the nearest 30 minutes, once the duration is known and only for a meeting that starts on or after the release day (`meeting_hours_release.since`); never for a typed or pasted meeting (no duration), for a CRM call or meeting activity, or before the meeting's day has come. It is the person's own entry from the moment it exists, counts like any other, has an empty note, sends no notification and is marked **From meeting** while it is recorded on a meeting (`origin: "meeting"` stays after any change, but the mark shows only while the entry's current target is a meeting, one since deleted included: moved to a project, a deal or other work it shows none, moved back onto a meeting it shows it again; the delete confirmation's sentence reads `origin` alone, so it still shows for a moved entry). **Untouched**: not changed by its person since it was recorded (any saved change of day, duration, note or target); only an untouched entry follows its meeting (day, duration, a participant removed, the meeting deleted). Deleting one is final: it is never recorded again for that person on that meeting; nor is one recorded for a person who already had an entry on the meeting when its duration became known (ADR 20261124-a-system-written-time-entry-follows-its-source-fact-only-…) |
| `category` | What a time entry on no entity is about (training, talk preparation, administration, …), from a list an admin manages; it may require a note. Not the inventory's asset category |
| `work type` | The optional kind of work of a time entry on a project or a deal, from one of two lists an admin manages (one per target); never on a meeting or on no entity |
| `retired` | A category or work type an admin withdrew: no longer offered for a new entry, kept by the entries that already have it, restorable; nobody, admins included, deletes one (AC-3.1, AC-3.2) |
| `see everyone's hours` | The permission `time-entry:read-all` (`admin` only by seed): reads every person's entries and totals through hours-api's oversight path (ADR 20261112-hours-api-time-entries-own-service-hours-catalog); never a write, and not part of the user directory's gate |
| `hours on a project` | The hours recorded on the project itself plus the hours recorded on the meetings linked to it now, whoever recorded them; every figure of the project-hours spec about a project's hours means these, as a deal's hours have always included its linked meetings'. A relink moves them at the next read (nothing is stored on the entry). Read from hours-api's `GET /time-entries/summary`, the Project filter, the by-project totals and the export's **Counts for project** column (specs/20261112-project-hours D78) |
| `record's hours summary` | `GET /time-entries/summary?projectId=\|dealId=`: the total hours on one project or deal (every person's), per work type, and per person only for the project's manager (`projectManagerId`), the deal's owner (`ownerUserId`) or a `time-entry:read-all` holder; readable by whoever the record's **owner** says may read the record, asked as the reader on every request, and never shown low (503 while the owner or Meetings cannot say). Shown by hours-ui's `./HostHours` (`hours.hostHours`) in the one **Hours** card of the project and deal pages (ADR 20261126-a-record-hours-summary-is-authorised-by-the-records-owner-…) |
| `consumption` | A project's **hours on a project** set against what its terms sold, composed by projects-ui from projects-api's `currentPeriod` and the summary: an hour package's hours used and left in its current period (or **Over by**, never a negative; **Expired** for a capacity package past its expiry), man-days (8 hours, one decimal) against a fixed price's estimated man-days and max effort, or a time-and-material project's Σ planned man-days; no money; since 2026-11-27 it also carries **signals** drawn on the project page only (the consumed percentage rounded down, a state — on track, close to the limit, over — decided on the exact hours, the excess, the time elapsed, date signals for an end date or a deadline that has passed or is near, and the bar that draws them), none per person, no state and no date signal for a closed or cancelled project, and every one that reads today taken from projects-api's `asOf` (specs/20261112-project-hours, ADR 20261126-a-figure-set-against-another-owners-figure-…) |
| `package period` | An hour package's current window, derived on read by projects-api (`currentPeriod { from, to, ended } \| null`, at the Europe/Zurich day): yearly, each 12 months from its start date, each on its own, unused hours never carried; capacity, from its start date to its expiry (or to today without one), `ended` once past it; `null` before the start date |

---

### Postforge (specs/20261222-postforge)

The authoritative glossary is `specs/20261222-postforge/spec.md` § Domain language (and the decision ledger beside it).

| Term | Meaning |
|---|---|
| `Postforge` | The tool's name in the suite, at `/social` (ledger D15); the service and the permission catalog are called `social` |
| `brand` | A label for whose voice a social account speaks (Bytes With Benefits, wellD); archived, never deleted; not a legal entity |
| `social account` | One profile on one platform (v1: `instagram` only), with exactly one brand; connected by a person through the platform's own sign-in |
| `media` | A published item as Instagram reports it (reel, feed post or carousel, story); stories are read only while they live |
| `snapshot` | One timestamped measurement of a media's metrics (keyed by the platform's own metric names) or of an account's counters; kept, never overwritten (append-only in the database) |
| `sync run` | One hourly pass reading an account from the platform and recording what it found; claimed, fenced by a lease, ended exactly once |
| `token state` | `connected`, `expiring` (within 7 days) or `disconnected` (with a reason such as `token_invalid` or `key_unavailable`) — the only thing about the credential ever shown |
| `tester` | An Instagram account added as a tester of the Meta app: while the app is in development mode only testers can complete Connect Instagram (ledger D13) |
| `social-editor` | The system role the seed creates, holding `social:access` and `content:manage` but not `account:manage` (ledger D12) |
| `content:manage` | Declared by the `social` catalog and read by no route of spec A: the editorial calendar's permission (spec B) |

## API contract (estimai-api)

Local base URL `http://localhost:8080`. The authoritative contracts are
`specs/20260606-estimate-persistence/plan.md` and `specs/20260807-estimate-sharing/plan.md`; each
service also serves its live OpenAPI document + Scalar reference. Estimates are persisted
as **whole documents** (JSONB); granular release/activity sub-resource endpoints remain an
explicit non-goal.

```
POST   /estimates                                  Create a new estimate
GET    /estimates?whose=mine|all&status=open|closed
                                                   List estimates the caller owns or collaborates on;
                                                   whose=all needs estimate:read-all (ADR 20261108-estimai-oversight-permission-amends-0036);
                                                   status absent = both
GET    /estimates/{id}                             Get the full estimate (returns an ETag)
PUT    /estimates/{id}                             Update in place — REQUIRES If-Match (ADR 20260807-optimistic-concurrency-version-if-match-cas-amends-0004)
DELETE /estimates/{id}                             Delete (owner only)
POST   /estimates/import                           One-time bulk import of legacy localStorage estimates

GET    /estimates/{id}/collaborators               List collaborators (+ live display identity)
POST   /estimates/{id}/collaborators               Grant access by email (owner only)
PATCH  /estimates/{id}/collaborators/{collabId}    Change access level (owner only)
DELETE /estimates/{id}/collaborators/{collabId}    Revoke access (owner only)
DELETE /estimates/{id}/collaborators/me            Leave a shared estimate
POST   /estimates/{id}/close | /reopen              Close / reopen (owner or editor, If-Match; ADR 20261105-estimai-closes-the-estimate-crm-follows)

POST   /system/deal-link-notices                   crm-api only (service JWT, scope deal-link-notices.send):
                                                   an estimate was linked to / unlinked from a deal (ADR 20261108-crm-pushes-deal-links-to-estimai)
```

Authentication: RS256 JWT issued by the `auth` service, verified via its JWKS endpoint with
the `aud` claim enforced (ADR 20260713-jwt-audience-claim-enforcement). Access is the caller's ownership **or** a row in the
service's own `estimate_collaborator` ACL (ADR 20260807-record-level-acl-resource-server-owned-access-primitive). Denials follow ADR 20260807-denial-taxonomy-shared-records-403-vs-404: **403** when a
relationship exists but the level is insufficient (`insufficient_access` / `owner_only`),
**404** only when no relationship exists at all. Writes without a valid precondition are
**428**; a stale one is **409** — both map to the same "reload" UX. A per-estimate size guard
rejects over-large payloads (413). Owner/collaborator display names are resolved live from
`auth POST /authz/users/identities` and fail **soft** to `status:"unknown"` (ADR 20260807-live-identity-resolution-by-id-fail-soft).
Errors are RFC 7807 Problem JSON; dates are ISO 8601.

Other services' contracts: `inventory-api` — `specs/20261006-hardware-inventory/plan.md` § API
contracts (capability × route matrix: 403 capability-absent, 404 out of scope; `/me/*` needs only
a valid JWT) plus its live OpenAPI/Scalar at `http://localhost:8083`; `auth`'s additions for it
(`POST /system/service-token`, `GET /authz/users/directory`) are in the same section.

---

## Data residency

wellD operates across Italy and Switzerland. Some clients are in regulated sectors
(energy, finance, healthcare). Apply these rules:

- Every backend **must** deploy to an EU region (Railway EU, Fly.io fra, Azure Switzerland North)
- Object storage is EU too — `REFUND_S3_REGION` / `INVENTORY_S3_REGION` (or, for a non-AWS
  endpoint, the `*_S3_EU_ENDPOINT_HOSTS` allowlist) are validated at startup and the process
  exits if it fails (ADR 20260716-eu-object-storage-refund-attachments); inventory has its own bucket, never refund's
- Meetings handles the most sensitive content in the suite (recorded conversations), so EVERY hop
  is EU/CH and checked at startup, the process exiting if one fails (ADR 20261104-meetings-ai-providers-eu-zero-retention, AC-4.9): its own
  audio bucket (`MEETINGS_S3_*`, never another tool's), transcription by Gemini on Vertex AI (`eu`
  multi-region, ADR 20261110-meetings-transcription-gemini-on-vertex-eu; Chirp 3 in `eu` as the rollback), summaries and Q&A by Claude on Vertex AI through the `eu`
  multi-region endpoint (`global`, `us` and London are refused; Claude Fable/Mythos excluded), and a
  transient Google Cloud Storage bucket in an EU/CH location that holds audio only while a
  transcription attempt runs (reached through its regional endpoint; 1-day lifecycle rule, soft delete
  0, versioning off and public access prevention verified at startup; deleted at attempt start, in
  `finally` and on explicit deletion, ADR 20261105-meetings-ai-providers-google-cloud-eu). A setting Google exposes (bucket rules, Vertex cache
  and request logging) that cannot be read is a refusal; one it does not expose (Speech data logging,
  contract type, Advanced AI consent) is a recorded go-live sign-off. Known, user-accepted exception
  (2026-11-05): Google may keep the async transcript result for about 5 days. `MEETINGS_AI_PROVIDER=fake`
  is refused in production. Audio is deleted by a bucket-wide 29-day lifecycle rule with versioning
  off (a missing or prefix-filtered rule, `Days > 29` or versioning Enabled stops the start,
  ADR 20261104-audio-retention-bucket-lifecycle-verified-at-startup); set and prove it with `infra/meetings-bucket-policy.sh`. Transcripts and summaries live
  in Postgres until the meeting is deleted; database backups keep deleted content for the backup
  retention period (open item R7 in specs/20261104-meetings). Provider DPAs are a go-live sign-off (plan O3)
- Postforge's thumbnails live in its OWN private EU bucket (`SOCIAL_S3_*`, validated at startup like the others, never another tool's) and its database in the EU region; the only third party it
  talks to is Instagram (Meta, US), which is the feature: no Operai content leaves but the OAuth parameters, and the browser never contacts Meta for data (only the authorize page, by the person's own navigation)
- No business data should be logged by the hosting provider beyond standard access logs
- Frontends are purely client-side — they transmit data only to the suite's own services
  (and, for admin-ui, address text to Google Places; ADR 20260804-google-places-browser-direct-referrer-restricted-key). meetings-ui sends microphone audio
  only to the meetings bucket by presigned POST and never to a third party; the browser never
  holds a provider key

---

## Spec-driven workflow

Features follow the WellForge spec-driven workflow: `specs/NNN-slug/` holds `spec.md`
(what & why) → `plan.md` (how) → `tasks.md` (ordered work), produced by
`/wellforge:spec`, `/wellforge:plan`, and `/wellforge:tasks` with a user approval
gate between each stage, then `/wellforge:implement` and `/wellforge:eval`. See
`specs/README.md`. The spec is the source of truth — if implementation reveals it's
wrong, update the spec first, then re-sync tasks. Run traces live in `.forge/runs/`.

---

## Development conventions

### Git
- Branch naming: `feat/`, `fix/`, `refactor/`, `chore/`
- Commit style: Conventional Commits (`feat: add AI cost column to summary`)
- **Integrating a feature branch: prefer `git merge --ff-only` or `git merge --squash`** so history stays linear and every commit on `main` is a Conventional Commit. Avoid `--no-ff` merge commits — a `Merge branch …` message is NOT a Conventional Commit and just adds noise. If a merge commit is genuinely unavoidable, give it a conventional subject (`chore(merge): …`). (Changelogs come from **Changesets**, not from commit messages — see below — so commit style no longer affects releases; keep it clean for history's sake anyway.)
- `main` is always deployable
- **Releases follow `RELEASING.md`** (root): checks before, the Changesets release commands, what follows the tag and what a release must never do — `/wellforge:release` loads it, and a person releasing by hand follows it too.
- A pre-commit hook runs betterleaks; reviewed placeholders (test DB URLs, compose defaults, example keys) are allowlisted by fingerprint in `.betterleaksignore`
- **Versioning & releases: [Changesets](https://github.com/changesets/changesets), independent per-app SemVer + an aggregate `operai` umbrella version** (see `.changeset/README.md`). Each app (`@operai/auth`, `@operai/refund-ui`, …) is versioned on its own; the root `operai` version is bumped by the **largest** per-app bump in each release. Flow (all local, `mise`-driven): when a feature lands, record intent with **`mise run changeset`** (pick the affected app(s) + patch/minor/major, commit the `.changeset/*.md` with the feature — a cross-app change selects BOTH apps in one changeset, since the apps aren't npm-linked). To release: **`mise run release:version`** (applies pending changesets → per-app version bumps + `CHANGELOG.md`, then the umbrella `operai` bump + root `CHANGELOG.md`; commit these), then **`mise run release:tag`** (per-app `@operai/x@a.b.c` + `operai@a.b.c` git tags) and `git push --follow-tags`. Nothing is published to npm (all apps are `private`). Run `pnpm install` at the repo **root** once so `@changesets/cli` is available. The package list Changesets enumerates lives in **`lerna.json`** (`version: independent`), NOT in a root `package.json` `workspaces` field or a `pnpm-workspace.yaml` — because this is a **mixed pnpm (frontends) + Bun (backends) monorepo**: pnpm honors `pnpm-workspace.yaml` and Bun honors `package.json` `workspaces`, so either would make a package manager try to treat all apps as one workspace and break the per-app installs / Vercel + Railway deploys. **Neither** pnpm nor Bun reads `lerna.json`, but Changesets/@manypkg does — so per-app installs and deploys stay completely untouched.

### Frontend
- **All files must be TypeScript** (`.ts` or `.tsx`) — never create `.js` or `.jsx` files
- Computation logic belongs in a hook or `lib/` module — in estimai-ui specifically, in
  `useEstimator.ts`; never in components
- Components receive data and callbacks as props; they do not compute
- CSS variables defined in the root `<style>` block in `EstimatorApp.tsx`; do not add
  external CSS files unless introducing a proper CSS module setup
- All numbers displayed to the user must be rounded (`.toFixed()` or `Math.round()`)
- **Building or changing any screen (page, dialog, form, list, table) in any frontend: FIRST load
  `operai-ui/docs/building-pages.md`** (the procedure, step by step) **and
  `operai-ui/docs/design-system.md`** (the rules it points to: tokens, which colours may be text,
  button variants by meaning, dialogs, forms, states, a11y). Then read `operai-ui/src/index.ts` for
  what exists. Working examples of each page type: Storybook § Pages
  (`operai-ui/src/pages/`, a generic example tool).
- Use `@operai/ui` components (`Button`, `ConfirmDialog`, `FormDialog`, `Field`, `DataTable`,
  `PageHeader`, `Banner`, `StatePanel`, …) instead of writing markup; never copy a component from
  another app. A pattern a second app needs goes INTO the library, with a story and a test. All six
  frontends use the library; a new tool wires it up before its first screen (`link:` devDependency,
  `shared` entry with `import: false`, `resolve.dedupe`, tsconfig `paths`, vitest alias — see
  `operai-ui/README.md`). A remote runs on the LIVE shell's library: add an export in one push and
  use it from a remote once that shell is live; remove or rename one only after no remote uses it
- **One styling dialect (ADR 20261031-one-styling-dialect-token-utilities):** colours and fonts are Tailwind token utilities (`text-soft`,
  `bg-ink-mid`, `border-rule`, `bg-org/10`, `font-mono`); never `var(--…)` in TS/TSX, never a colour
  in `style`, never an arbitrary colour class (`text-[#…]`) — ESLint rejects all three in every app.
  A status → colour map holds complete class strings. Inline `style` only for runtime values
  (width, position). A new colour is a new token — and a new component class a new rule — in `operai-ui/src/styles/tokens.core.css`, never in `tokens.css`
- Never restyle colour, border or radius of a library component or `.btn`; never use `--muted` for
  text a user must read (it fails WCAG AA)
- Library components take every user-visible string as a prop — copy stays in the app's strings module
- **Copy and language (INC-24/25):** every user-visible string lives in the app's strings module as an
  `en` catalog plus a complete `it: typeof en`, exported via `selectStrings({ en, it })`; each app tests
  parity (`catalogGaps`) and scans every `.tsx` for hardcoded copy. The shell sets `<html lang>` once at
  startup; never detect the language in an app. Sentence case everywhere. **Exception:** desk-portal, outside the shell, takes the browser's
  language and offers a switch (its strings live in `src/strings/`, `en` plus `it: Strings`, without `selectStrings`)
- **Format and icons:** dates/amounts/numbers only through the library formatters (`formatDate` dd.mm.yyyy,
  `formatMoney(cents, currency)`, `formatNumber`); statuses through `StatusBadge` with the app's one
  domain→meaning map; icons only through `Icon` — never an emoji or a Unicode glyph as an icon
- Authenticated backend calls go through `apiFetch` (`src/lib/api.ts`, or `shell/session`'s
  for the other remotes) — it attaches the Bearer JWT to trusted origins only and handles the
  401 refresh-retry-redirect (ADR 20260607-jwt-in-memory-never-web-storage)
- A remote owns no auth guard and no chrome — the shell does (ADR 20260709-suite-frontend-module-federation). Any screen every
  signed-in user must reach regardless of app-access grants belongs in the shell (ADR 20260804-shell-identity-scoped-non-tool-screens-account-route)
- Every remote exposes `./version` for the shell's About modal; a shell↔remote seam must
  degrade silently when a remote predates the export, never block or throw (ADR 20260803-suite-version-generated-file-federated-export)

### Backend services (auth, estimai-api, notify-api, refund-api, inventory-api — Bun + Hono)
- Validate all environment variables at startup (`src/lib/env.ts`); `process.exit(1)` on missing
- Routes grouped by feature directory, registered in `src/index.ts`; OpenAPI in `src/openapi/`
- Database access only through the Prisma client in `src/lib/db.ts`
- Prisma migrations — never modify existing migration files
- Return RFC 7807 Problem JSON for all error responses (global `app.onError`/`app.notFound`)
- Money is stored and computed in integer minor units — never `Decimal`, never float; round
  exactly once, at compute time, with one canonical rule (ADR 20260720-mileage-rate-money-precision-integer-micros)
- Derived lifecycle state (expiry, orphan reconciliation, PDF regeneration) is computed
  on read, never written by a cron or queue sweep (ADR 20260714-invitation-lifecycle-derived-expiry-state/0016/0019)
- When adding a cross-service env var, update `tools/env-doctor`'s manifest — it is the
  contract, and CI checks it (`.github/workflows/env-doctor.yml`)

### Rust service (letterhead-api)
`letterhead-api/` is the one Rust service (ADR 20261116-letterhead-api-is-a-rust-service-with-typst-embedded-for-document-layout-only): Rust is for document layout ONLY. Every other backend stays Bun + Hono +
TypeScript, and a second Rust service, or Rust in any other service, needs its own ADR.
- **Layout:** a Cargo workspace. `engine/` (`letterhead-engine`) is pure: content model, validation, layouts, outputs. It does no
  I/O — no file system, no network, no clock, no process, no environment, no async runtime — which is what makes the render deterministic
  (AC-1.4) and its file system closed (AC-2.2); a test in `engine/src/lib.rs` fails when a dependency or a source line breaks that rule.
  `api/` (`letterhead-api`) is the supervisor: HTTP, authentication, the worker pool, Postgres, the bucket, logging.
  Everything the engine needs is passed in.
- **Toolchain:** Rust is pinned EXACT in `mise.toml` (`rust`, with `rustfmt` and `clippy`), in the Dockerfile builder (`ARG RUST_VERSION`)
  and as `rust-version` in `letterhead-api/Cargo.toml`; change the three together. `Cargo.lock` is committed and every build uses `--locked`.
- **Format and lint:** `cargo fmt --all --check` and `cargo clippy --workspace --all-targets -- -D warnings`. `unsafe` is forbidden
  (`[workspace.lints]`). Never silence a lint to pass: fix it, or `#[expect(lint, reason = "…")]` with the reason.
- **Tests:** `cd letterhead-api && cargo test --workspace --locked` (or `pnpm test` there: the shim runs the same). Unit tests sit beside
  the code; the engine's golden corpus and the supervisor's integration tests come with the tasks that add them.
- **Environment:** `api/src/env.rs` reads and validates every variable once at startup and exits 1 listing all problems; it is the only
  reader of the environment. An error line names the variable and the rule, never a value; secrets are `Secret` (redacted `Debug`).
  The S3 EU-residency guard is a port of `crm-api/src/lib/s3Residency.ts` and also stops the start. A new variable goes in `env.rs`,
  in `tools/env-doctor/manifest.ts` and in the README table, in the same change.
- **Errors:** RFC 7807 `application/problem+json` with a `code`, as in every other backend; no error body repeats request text (AC-3.6).
- **Release:** Changesets versions it from `letterhead-api/package.json` (a shim: name, version, CHANGELOG; no dependencies). The Cargo
  version is NOT the release version. `letterhead-api` is in `lerna.json`, `changeset-check.yml` and the env-doctor manifest BY NAME:
  nothing else triggers them for a service without its own `package.json` of dependencies.
- **Image:** `letterhead-api/Dockerfile`, multi-stage, ending in non-root `debian:bookworm-slim`; one binary. It has no curl or wget:
  the HEALTHCHECK is `letterhead-api healthcheck`.
- **Running it:** `mise run dev:letterhead` (host, port 8088, local defaults, no `.envrc`), or `docker compose up letterhead-api`.
- **Migrations:** `letterhead-api migrate` applies the migrations embedded in the binary (`sqlx::migrate!`) and exits. It reads only
  `DATABASE_URL`, exits 0 when nothing is left to apply, and on failure exits non-zero with a message that never holds the URL. `serve`
  never migrates and refuses to start on a database that is behind. Locally: `mise run db:migrate`, or compose's one-shot
  `letterhead-api-migrate`, which `letterhead-api` waits for. On Railway it is the service's `preDeploy` (`.railway/railway.ts`:
  `start: "letterhead-api"`, `preDeploy: "letterhead-api migrate"`); the image has `CMD`, not `ENTRYPOINT`, so both are whole commands. A new
  migration file is picked up by the next build (`api/build.rs`).
- **Railway and performance:** the service, its `letterhead` bucket (`ams`) and its custom domain are declared in `.railway/railway.ts`
  (`limitOverride` 2 vCPU / 4 GB for 2 workers x 1 GiB plus the supervisor). `letterhead-api/perf/` measures the 10-page offer
  (50 sequential previews and 50 PDFs, p50 and p95, against AC-1.9 and AC-1.10) with a service credential, locally against a container
  started with the same limits, and on the deployed service in T40; its README has both recipes.

### All services
- No hardcoded strings that appear in the UI — use constants (e.g. `src/strings.ts`) or i18n
  from day one; the suite needs Italian and English at minimum. `estimai-ui` enforces this
  with a `noHardcodedStrings` test.
- Dates and durations always in ISO 8601 in API contracts; display formatting is a UI concern

---

## Running locally

### The whole suite (preferred)
```bash
mise run db:migrate   # once: Postgres up + Prisma migrations for every backend (meetings and hours included)
mise run dev          # everything, with HMR — opens http://localhost:5173 (the shell) once it answers;
                      # OPERAI_NO_OPEN=1 skips the browser
mise run dev:web      # frontends only (backends already running elsewhere)
mise run dev:preview  # frontends build+preview — no HMR, mirrors the deploy shape
```

Ports: auth `3001`, estimai-api `8080`, notify-api `8081`, refund-api `8082`, inventory-api `8083`,
crm-api `8084`, meetings-api `8085`, projects-api `8086`, activities-api `8087`, letterhead-api `8088` (Rust), **accounting-api `8089`**, hours-api `8090`, **social-api `8091`**, the fake Instagram `4999` (dev and e2e only), shell `5173`, estimai-ui `5174`, refund-ui `5175`, notify-ui `5176`,
admin-ui `5177`, inventory-ui `5178`, crm-ui `5179`, meetings-ui `5180`, projects-ui `5181`, letterheads-ui `5182`, **accounting-ui `5183`**, hours-ui `5184`, **social-ui `5188`**, desk-portal `5190`; MinIO S3 `9000`
(console `9001`). Frontend ports are pinned in each app's `vite.config.ts`. The e2e serves each remote by `build && preview` on its own numbering
(`shell/playwright.config.ts`): accounting-ui is on `5185` there (`E2E_ACCOUNTING_REMOTE_PORT`), because `5183` is another remote's preview in that file.
`accounting-api` has its own logical database `accounting`, created by the idempotent compose one-shot `accounting-createdb` (run by `mise run db:migrate` and named in
the `dev` tasks' `docker compose up`), and its own `.envrc` and `.env.example`.
`social-api` (specs/20261222-postforge) likewise has its own logical databases, `social` and `social_test`, created by the compose one-shot `social-createdb` (run by `mise run db:migrate`, named in the `dev`
tasks), and a private `social` bucket made by `minio-createbucket`; social-ui is `5188` in dev and `5189` in the e2e preview (`E2E_SOCIAL_REMOTE_PORT`). `mise run dev` also starts the **fake Instagram**
(`bun run fake:instagram` in `social-api`, loopback `4999`: no credential, no network).

Prereqs (once): direnv installed and each `.envrc` allowed (`direnv allow auth`, likewise
`estimai-api`, `notify-api`, `refund-api`, `inventory-api`, `crm-api`, `meetings-api`, `projects-api`, `activities-api`, `accounting-api`, `hours-api`, `social-api` once a person has created its `.envrc`, `admin-ui`), 1Password CLI signed in, and
`ENABLE_TEST_AUTH=true` for a seeded local session. `mise run dev` invokes `direnv exec`
explicitly — direnv's shell hook does not fire for a non-interactive mise task. Meetings runs against
fake transcription/LLM providers locally (`MEETINGS_AI_PROVIDER=fake`, refused in production) until
the Google Cloud project is provisioned (ADR 20261105-meetings-ai-providers-google-cloud-eu). `hours-api` has a committed `.envrc` like the
others (it loads the 1Password service-account token, `source_up`, the gitignored `.env`, and derives `DATABASE_URL`
from the shared local Postgres credentials), so `DATABASE_URL` is no longer in its example file: a
person runs `direnv allow hours-api`, copies `hours-api/.env.example` to its gitignored `hours-api/.env` and fills it (bun,
`prisma.config.ts` and direnv load it). **Secret values never go in a `.envrc`** — those are committed and hold only `op read` references
or non-secret derivations — but in the uncommitted per-service `.env`. Until hours-api's `.env` exists hours-api exits at start naming each missing variable
and the rest of the stack keeps running. It also needs an `hours-api` entry (scope `meetings.hosts.read`) in `auth`'s
`SERVICE_CLIENTS`, its secret kept where auth keeps the others (never a committed file), and `SERVICE_AUDIENCE` in
meetings-api's environment — without them a meeting's deal or project reads as unavailable, and a deal's or a project's summary and filter are refused as
unavailable (a record's hours are never shown low, specs/20261112-project-hours); nothing else is affected. The automatic entries
(specs/20261112-meeting-hours) need two more things: the `meetings-api` entry of `SERVICE_CLIENTS` must carry `meeting-hours-notices.send`
(`notifications.push host-notices.send users.status.read task-meetings.write meeting-hours-notices.send`) and hours-api's `SERVICE_AUDIENCE` must equal auth's, since hours-api now verifies
meetings-api's service JWT. `HOURS_API_URL` needs nothing locally (meetings-api defaults it to `http://localhost:8090`; under `NODE_ENV=test` the channel is
off whatever the environment holds). Without the scope no meeting records hours: each notice answers 401, waits in the outbox and is delivered once
the scope is there, nothing lost.

The service desk portal needs variables of its own in `projects-api`'s and `notify-api`'s dotenv files and two more scopes on
`projects-api`'s service client: infra/README.md § Service desk portal release, "Local and e2e". `mise run dev` serves it on `:5190`.

`social-api` is set up by a person the same way: create `social-api/.envrc` (committed shape of the others', `source_up` and non-secret derivations, **never a secret value**) and run `direnv allow social-api`, then copy
`social-api/.env.example` to its gitignored `.env`. `SOCIAL_TOKEN_KEYS` is **required** (`1:<base64 of 32 bytes>`, `openssl rand -base64 32`; keep it in 1Password): until it is set social-api exits at start naming the variable
and the rest of the stack keeps running. The three `INSTAGRAM_*` variables are all or none (none = Connect is off, AC-2.9), and `SOCIAL_INSTAGRAM_MODE=fake` there points it at the local fake Instagram (refused in
production; `mise run dev` never selects it). It needs no `SERVICE_CLIENTS` entry (it calls `auth` only) but an `auth` whose seed knows the `social` catalog, and a user holding `social:access`. The release is
`infra/README.md` § Postforge release runbook (the Meta app in development mode with @welldsagl as a tester, the redirect URI `https://operai.welld.io/social/connect/instagram`, generating and rotating the
key, the leaked-key procedure, the history import, and T-live, the person's one probe against the real API).

### Database + object storage (shared)
```bash
docker compose up -d postgres minio minio-createbucket   # PostgreSQL 17 :5435, MinIO :9000
```

`minio-createbucket` also creates the private `meetings` bucket with the 29-day expiration rule and
versioning off, which meetings-api checks at startup (ADR 20261104-audio-retention-bucket-lifecycle-verified-at-startup). Verify it (needs the AWS CLI and `jq`;
the default MinIO dev credentials):

```bash
MEETINGS_S3_ACCESS_KEY_ID=minioadmin MEETINGS_S3_SECRET_ACCESS_KEY=minioadmin \
  infra/meetings-bucket-policy.sh --check --endpoint http://localhost:9000 --bucket meetings --path-style
```

### A single frontend
```bash
cd estimai-ui        # or shell / refund-ui / admin-ui / notify-ui / inventory-ui / crm-ui / meetings-ui / projects-ui / accounting-ui / hours-ui / desk-portal
pnpm install
pnpm dev              # standalone; a remote still needs the shell for an authed session
pnpm lint             # ESLint
pnpm build            # tsc -b + vite build (typecheck happens here)
pnpm test             # vitest
```

The shared design system (`operai-ui/`) is not an app; it has its own checks and Storybook:

```bash
mise run ui:storybook   # http://localhost:6006 — components, foundations, page compositions, both themes
mise run ui:check       # library typecheck/lint/tests/Storybook build + build & test of every consumer
```

`estimai-ui` has **no** `e2e` script. Playwright for every remote runs from the shell host:

```bash
cd shell
pnpm e2e                              # whole suite (needs the stack up: mise run dev)
pnpm e2e estimate-sharing.spec.ts     # one spec
pnpm e2e:ui                           # interactive
```

#### Accounting and Refund in the e2e (specs/20261119-accounting, specs/20261118-refund-accounting-export)

The refund-accounting journeys need three services wired together, not just refund-api:

- **accounting-api** (`:8089`, `mise run dev` or `cd accounting-api && direnv exec . bun run dev`) with its database `accounting` migrated
  (`mise run db:migrate`, or `docker compose run --rm accounting-createdb && (cd accounting-api && bun run db:deploy)`), run with
  **`ACCOUNTING_FX_SOURCE=off`**: no call to the federal source, and the accounting specs type their rates by hand. accounting-ui is served by the e2e on `:5185`
  (`E2E_ACCOUNTING_REMOTE_PORT`); the shell build is told the API's origin by `VITE_ACCOUNTING_API_URL` (`E2E_ACCOUNTING_API_URL`, default `http://localhost:8089`).
- **refund-api** with **`ACCOUNTING_INTERNAL_URL`** set (it exits 1 at startup without it; `http://localhost:8089` locally, `mise run dev` defaults it, compose uses
  `http://accounting-api:8089`). `REFUND_FX_SOURCE` no longer exists: refund-api fetches no rate.
- **auth** with `ENABLE_TEST_AUTH=true`, its seed applied (the `admin` role holds `accounting:read` and `accounting:manage`), and `SERVICE_CLIENTS` giving refund-api's
  entry the scope **`accounting.reference.read`** (and **`users.contact`** only for the production release window, removed after it, T84) (`auth/.env.example`; in a shared environment edit it only after the auth that knows the scope is deployed, or auth
  stops at startup).

The suite's global setup (`shell/e2e/global-setup.ts`) then does three things before any spec, in this order, and fails the whole run naming the command when one cannot run:

1. Checks that accounting-api answers `/health` (`E2E_ACCOUNTING_API_URL`, default `http://localhost:8089`).
2. Runs `direnv exec . bun run seed:welld-ch` in `accounting-api/`: loads WellD CH's ledger accounts and VAT codes into Accounting where they do not exist (idempotent, never
   changes an entry that exists). `E2E_SKIP_ACCOUNTING_SEED=1` skips it, when accounting enters the list by hand.
3. Runs `direnv exec . bun run accounting:release` (propose, then the real run, below) in `refund-api/` (specs/20261118-refund-accounting-export, T12). refund-api answers every approval with 409
   `accounting_release_pending` until that script has run once against the database it uses, so without it every journey that approves a request fails. The script reads
   Accounting first (step 2 must have run, and accounting-api be reachable; otherwise it exits 2 and writes nothing), is idempotent, seeds Refund's type defaults, and prints
   one summary line, which the setup logs. The release needs the register export and a confirmed pairing file, so the setup (specs/20261124-receipt-numbers-from-the-register, plan § e2e and local) does three steps in a temp directory (mode 0700, removed whatever the outcome): (1) `--dry-run --register refund-api/scripts/fixtures/synthetic-register-header-only.xlsx --propose <tmp>/pairing.csv` (output "already completed" = stop); (2) rewrites every `proposed` record to `confirmed` itself (an `unresolved` one fails the setup and names the command to inspect it); then gives every `@operai.test` employee that shares a receipt-number prefix and has no receipt code an unused one (through refund-api's route, as a seeded admin; a real person is never touched), because the release refuses such an employee (exit 9) and a dev database that ran journeys with the release skipped holds many "E2E …" accounts with the same initials; (3) the real run with `--pairing`. It needs refund-api's migrations applied (`cd refund-api && bun run db:deploy`).
   `E2E_SKIP_REFUND_ACCOUNTING_RELEASE=1` skips it, for a run of specs that never approve a refund request; a run that skips it proves nothing about approvals.

Like `mise run dev`, the setup defaults **`ACCOUNTING_INTERNAL_URL`** for the refund script to `E2E_ACCOUNTING_API_URL` (default `http://localhost:8089`) when it is not already exported
(refund-api's direnv file does not set it). A fourth step, the legal-entity registry, runs the CRM import (`auth/scripts/import-crm-legal-details.ts --apply`) under `direnv exec` in `auth/`,
with crm-api's `DATABASE_URL` (read the same way) as the CRM source, so `POSTGRES_USER` / `POSTGRES_PASSWORD` need not be exported (the `mise run legal-entities:import` task still uses
them, defaulting to `postgres:postgres`); like that task it refuses a database that is not on this machine unless `E2E_ALLOW_REMOTE_DB=1`, and prints no URL.

Both scripts run under `direnv exec`, so each writes to the database its service's `.envrc` names (the shared dev one). To aim them at another database set
**`E2E_ACCOUNTING_DATABASE_URL`** (accounting-api's database, for `seed:welld-ch`) and **`E2E_REFUND_DATABASE_URL`** (refund-api's, for `accounting:release`) to postgres URLs:
the value replaces `DATABASE_URL` for that one script, is never printed, and **must be the database the running service uses**, or the setup and the specs would
disagree. The journeys (`accounting.spec.ts`, `accounting-access.spec.ts`, `refund-accounting-settings.spec.ts`, `refund-accounting.spec.ts`) write their own accounts, VAT
codes and exchange rate through accounting-api's routes and put back the defaults they changed.

### Auth service
```bash
cd auth
bun install
cp .env.example .env  # fill in credentials (or use direnv + 1Password via .envrc)
bun run db:migrate    # Prisma migrate dev
bun run dev           # http://localhost:3001 (hot reload)
bun run typecheck     # tsc --noEmit
bun test
```

### letterhead-api :8088 (Rust)
Not the shape below: see **### Rust service (letterhead-api)** — `mise run dev:letterhead` (host) or `docker compose up letterhead-api`;
`cd letterhead-api && cargo test --workspace --locked`.

### Resource backends (estimai-api :8080, notify-api :8081, refund-api :8082, inventory-api :8083, crm-api :8084, meetings-api :8085, projects-api :8086, activities-api :8087, accounting-api :8089, hours-api :8090, social-api :8091)
Same shape as the auth service (Bun + Hono + Prisma, own logical DB, own `.envrc`):
`bun install`, `bun run db:migrate`, `bun run dev`. See **### Resource backends** under
Tech stack for what each one is; `REFUND_S3_*` / `INVENTORY_S3_*` / `MEETINGS_S3_*` point at local MinIO in dev
— check `infra/README.md` for the deployed-environment state and the inventory rollout checklist.

The one-off legacy register import is a script, dry-run by default (see `infra/README.md`
§ Legacy register import — `--apply` additionally needs `--expected-opening-cents`):

```bash
cd inventory-api
bun scripts/import-legacy.ts --file <register.xlsx>                                         # dry run
bun scripts/import-legacy.ts --file <register.xlsx> [--user-map <users.json>] \
  --expected-opening-cents <cents> --apply                                                    # writes
```

### Checking the env contract before a deploy
```bash
mise run env:doctor -- --env production --dir ./resolved   # one <service>.env per service
mise run env:doctor                                        # the production templates (what CI runs)
mise run env:doctor -- --env local                         # this machine: each <service> dotenv file + what direnv resolves
```

### Before pushing
```bash
mise run changeset:check   # local parity with CI — did this branch's app-code change get a changeset?
```

---

## Operai suite — future tools

Shipped today: **EstimAI**, **Rimborsi** (refund), **Admin**, **Notify**, **Inventory**, **CRM**, **Meetings**, **Projects**,
**Hours** — see the table at the top. Still on the roadmap, not yet built:

| Tool | Purpose |
|---|---|
| **ReviewAI** | AI-assisted code and architecture review checklists |
| **RetroAI** | Sprint retrospective facilitation and pattern detection |
| **ProposAI** | Consulting proposal drafting from project briefs |

All tools share the Operai design system, `@operai/ui` (DM Sans / DM Mono / Syne, dark ink palette, purple AI accent).
A new tool is a federated remote mounted by the shell (ADR 20260709-suite-frontend-module-federation), gated by an `(appId, "access")`
grant in `auth`'s catalog (ADR 20260713-authz-hand-rolled-rbac-abac-epoch-claims), and — if it owns data — a JWKS resource server of its own
(ADR 20260703-jwt-resource-server-remote-jwks/0010).

---
<!-- VERCEL BEST PRACTICES START -->
## Best practices for developing on Vercel

These defaults are optimized for AI coding agents (and humans) working on apps that deploy to Vercel.

- Treat Vercel Functions as stateless + ephemeral (no durable RAM/FS, no background daemons), use Blob or marketplace integrations for preserving state
- Edge Functions (standalone) are deprecated; prefer Vercel Functions
- Don't start new projects on Vercel KV/Postgres (both discontinued); use Marketplace Redis/Postgres instead
- Store secrets in Vercel Env Variables; not in git or `NEXT_PUBLIC_*`
- Provision Marketplace native integrations with `vercel integration add` (CI/agent-friendly)
- Sync env + project settings with `vercel env pull` / `vercel pull` when you need local/offline parity
- Use `waitUntil` for post-response work; avoid the deprecated Function `context` parameter
- Set Function regions near your primary data source; avoid cross-region DB/service roundtrips
- Tune Fluid Compute knobs (e.g., `maxDuration`, memory/CPU) for long I/O-heavy calls (LLMs, APIs)
- Use Runtime Cache for fast **regional** caching + tag invalidation (don't treat it as global KV)
- Use Cron Jobs for schedules; cron runs in UTC and triggers your production URL via HTTP GET
- Use Vercel Blob for uploads/media; Use Edge Config for small, globally-read config
- If Enable Deployment Protection is enabled, use a bypass secret to directly access them
- Add OpenTelemetry via `@vercel/otel` on Node; don't expect OTEL support on the Edge runtime
- Enable Web Analytics + Speed Insights early
- Use AI Gateway for model routing, set AI_GATEWAY_API_KEY, using a model string (e.g. 'anthropic/claude-sonnet-4.6'), Gateway is already default in AI SDK
  needed. Always curl https://ai-gateway.vercel.sh/v1/models first; never trust model IDs from memory
- For durable agent loops or untrusted code: use Workflow (pause/resume/state) + Sandbox; use Vercel MCP for secure infra access
<!-- VERCEL BEST PRACTICES END -->
---

## Architecture decisions

- [20260607] JWT in memory, never web storage — cache the RS256 JWT in a module-scope variable in `src/lib/api.ts`; never write it to localStorage/sessionStorage (see docs/adr/20260607-jwt-in-memory-never-web-storage.md)
- [20260607] Sign-in page hosted by auth service — central `GET /sign-in` (Hono JSX) serves all Operai tools; frontends redirect unauthenticated users there (see docs/adr/20260607-sign-in-page-hosted-by-auth-service.md)
- [20260703] estimai-api is Bun + Hono + TypeScript, not Kotlin/Spring Boot — one backend stack across the monorepo; supersedes the earlier Kotlin/Spring intention (see docs/adr/20260703-estimai-api-bun-hono-typescript.md)
- [20260703] Estimate persistence: JSONB document + denormalised listing columns — one `estimate` row with `content` JSONB; `name`/`author`/`sizeBytes`/timestamps as columns; fidelity is semantic deep-equal; 1 MiB size guard; no count quota (see docs/adr/20260703-estimate-persistence-jsonb-document.md)
- [20260703] JWT resource-server verification via remote JWKS — `estimai-api` verifies Bearer JWTs with `jose createRemoteJWKSet` pinned to RS256 + issuer; all queries scoped to `sub`; not-owned records return 404 not 403; establishes the pattern for all future Operai resource services (see docs/adr/20260703-jwt-resource-server-remote-jwks.md)
- [20260709] Operai suite frontend composition via Module Federation — a shell host owns shared chrome/session (ADR 20260607-jwt-in-memory-never-web-storage/0002/0005 reused via `shell/session`); tools mount as path-basepathed remotes with no own auth guard/chrome; remote URLs resolved at runtime per-env, never build-baked (see docs/adr/20260709-suite-frontend-module-federation.md)
- [20260713] Authorization model: hand-rolled RBAC/ABAC in the auth service, identity+epoch JWT claims, live permission resolution — do not embed roles/permissions in the JWT (identity + `perm_epoch` only); resolve effective permissions live via `GET /authz/me`, cached in-memory and revalidated on navigation, so revocation is immediate; per-app catalog + admin API live inside `auth` (see docs/adr/20260713-authz-hand-rolled-rbac-abac-epoch-claims.md)
- [20260713] SSE stream authentication via a short-lived single-use ticket — `EventSource` cannot send an Authorization header, so the client mints a ~30s single-use ticket via `POST /notifications/stream-ticket` (normal Bearer/JWKS path) then opens `EventSource(GET /notifications/stream?ticket=…)`; the 7-day JWT never enters a URL (see docs/adr/20260713-sse-stream-auth-short-lived-ticket.md)
- [20260713] Notification center as a standalone JWKS resource service (`notify-api`) + federated remote (`notify-ui`), with only the bell/raise-capability/SSE-manager/`ToastHost` living in the shell — never add notification business logic to `shell/session`; the raise-capability's request shape reserves an inert `recipient` field for Refund's future cross-user notifications (see docs/adr/20260713-notification-center-standalone-service-shell-seam.md)
- [20260713] JWT `aud` (audience) claim now enforced across `auth` and every resource server — `notify-api` is the suite's first real second JWKS resource server, tripping ADR 20260703-jwt-resource-server-remote-jwks/ADR 20260713-authz-hand-rolled-rbac-abac-epoch-claims's deferred trigger; `auth` stamps `audience` via `definePayload`, and `estimai-api`/`notify-api` verify it via `AUTH_AUDIENCE`, closing the unscoped cross-service token-replay gap (see docs/adr/20260713-jwt-audience-claim-enforcement.md)
- [20260714] notify-api email as a second delivery channel — a new `email` channel (raw address, Resend, bilingual) sits alongside the existing `inApp` (`sub`) channel; `auth` triggers sends via `POST /system/emails`, deliberately NOT a user JWT/JWKS path (ADR 20260703-jwt-resource-server-remote-jwks); fixed escaped templates; the original service-to-service trust is superseded by 0049 (see docs/adr/20260714-notify-api-email-channel-service-trust.md)
- [20260714] Invitation activation via two better-auth hooks + soft-delete lifecycle — `user.create.after` matches a pending invite by OAuth-**verified** email (new users only); `session.create.before` blocks/re-activates a soft-deleted user's return sign-in; deletion is soft (`deletedAt`) with a synchronous session-revocation + `perm_epoch` bump cascade, resource servers untouched at delete time; the **accepted residual-JWT window** (a deleted user's already-issued short-lived JWT stays valid until it expires) is a deliberate ADR-0005-preserving trade-off, with a resource-server liveness/epoch check named as the escalation path (see docs/adr/20260714-invitation-activation-hooks-soft-delete-lifecycle.md)
- [20260714] Invitation lifecycle expiry is derived, not scheduled — `expired` = `status=='pending' && expiresAt<=now`, computed on read, never written by a background job; reconcile-on-write flips stale `pending` rows before insert so the `email WHERE status='pending'` partial-unique index never blocks a fresh invite for a dead address; do not add a cron/queue expiry sweep for this or similar future lifecycle features (see docs/adr/20260714-invitation-lifecycle-derived-expiry-state.md)
- [20260716] refund-api is the suite's first authorization-enforcing resource server — a new Bearer-authed `auth GET /authz/resolve` (forwards the caller's already-verified JWT, no new secret) is resolved via `refund-api`'s `authzMiddleware`, cached in-process by `(sub, perm_epoch)` with a 30s TTL backstop; capability-absent denials are 403, record-level ownership/entity failures are 404 (ADR-0005-style, no existence leak); an `auth` outage fails **closed** (503), never open — realizes ADR 20260713-authz-hand-rolled-rbac-abac-epoch-claims's explicitly deferred resource-server side (see docs/adr/20260716-refund-api-authorization-enforcing-resource-server.md)
- [20260716] Entity-scoped ABAC in refund-api evaluates specs/20260713-auth-roles-permissions's entity condition at **request** level — "at least one line's entity matches the caller's `user.entity`" — never per-line; "global" review scope is composed via the resolver's pre-existing widest-wins union (no `accounting-global` role is seeded); approve/reject/set-approved-total always apply **whole-request**, even across an out-of-scope line (see docs/adr/20260716-entity-scoped-abac-refund-api.md)
- [20260716] Refund receipt attachments live in EU-region S3-compatible object storage, reached only via presigned URLs (policy-capped ≤10 MiB, `pdf`/`jpeg`/`png` POST; ~60s authz-gated GET) — never proxy file bytes through refund-api; two-phase `pending`→`confirm` upload, orphans reconciled on read (only `stored` ever surfaced), no cron (ADR 20260714-invitation-lifecycle-derived-expiry-state posture); `REFUND_S3_REGION` is validated against an EU allowlist at startup (see docs/adr/20260716-eu-object-storage-refund-attachments.md)
- [20260716] notify-api gains `POST /system/notifications` (mirrors ADR 20260714-notify-api-email-channel-service-trust's `/system/emails`) for cross-user in-app push, activating ADR 20260713-notification-center-standalone-service-shell-seam's reserved `recipient` seam for refund-api's decision notifications; best-effort, never rolls back the decision; the user-JWT `POST /notifications` stays strictly self-only (OWASP A01); the caller authentication is superseded by 0049 (see docs/adr/20260716-system-notifications-cross-user-trigger.md)
- [20260716] refund-api's financial audit trail (`RefundAuditEntry`) is append-only at the **database** level, not just by absent route — a `CREATE RULE`/trigger blocks `UPDATE`/`DELETE` outright, and `onDelete: Restrict` makes any request with an audit row (i.e. anything past `draft`) physically undeletable; the reusable pattern for future financial/governance records in the suite (see docs/adr/20260716-immutable-financial-audit-trail-refund.md)
- [20260719] Compiled-batch PDF generation runs server-side in refund-api with `pdf-lib` (pure-TS, no headless browser) — never a Puppeteer/Chromium dependency; the PDF is a **deterministic, regenerable cache derived from `RefundBatchItem`**, not the source of truth, so the compile transaction commits before the EU-bucket `PutObject` and a failed write is lazily re-rendered on the next read, with no 4th "compiling" batch status (see docs/adr/20260719-refund-batch-pdf-generation-pdf-lib.md)
- [20260719] `RefundStatus` gains a fifth, terminal `paid` value — **supersedes 007's "no fifth value" schema-comment freeze**; batch membership is split between the live `RefundRequest.batchId` claim pointer (dedup, overwritable) and the append-only `RefundBatchItem` (permanent history); compile-time claim uses `SELECT … FOR UPDATE` + `batchId IS NULL` CAS to prevent double-pay, mark-paid/discard use a `status='compiled'` CAS for exactly-once terminal transitions (see docs/adr/20260719-refund-batch-paid-lifecycle-extension.md)
- [20260719] The compiled-batch email carries an **in-app deep link** (`/refund/batches/:id`), never a raw presigned S3 URL and never a PDF attachment — the recipient must sign in and pass the same `request:review` authz check as any in-app batch view before a short-lived presigned GET is minted; sent only to the single configured `REFUND_ACCOUNTING_DISTRIBUTION_EMAIL`; `notify-api`'s email channel (ADR 20260714-notify-api-email-channel-service-trust) gains one new template + per-template `data` shape, explicitly **not** attachment support (see docs/adr/20260719-refund-batch-signed-link-email-delivery.md)
- [20260719] Batch audit trail extends ADR 20260716-immutable-financial-audit-trail-refund in place — new `AuditAction` values (`batch_compiled`/`batch_paid`/`batch_discarded`) + a nullable `batchId` FK on the existing `RefundAuditEntry`, one row per affected request per action, reusing the same DB-level immutability trigger and `onDelete: Restrict` retention with **no new mechanism**; membership is retained forever via ADR 20260719-refund-batch-paid-lifecycle-extension's `RefundBatchItem` even after discard/re-inclusion (see docs/adr/20260719-refund-batch-audit-trail-extension.md)
- [20260720] Mileage rate model lives entirely in refund-api (not auth) — per-entity effective-dated rate series resolved derived-on-read (ADR 20260714-invitation-lifecycle-derived-expiry-state lineage, never cron), a travel_km line's computed amount snapshots exactly once at submit and clears on withdraw-to-draft, `rate:read`/`rate:manage` is a NEW global (non-entity-scoped) catalog permission (deliberate contrast with ADR 20260716-entity-scoped-abac-refund-api), and the management screen calls refund-api's `/rates` directly — refund-api stays the sole owner of rate data and all money logic; amended 2026-11-13: the screen (with the distribution email setting) moved from admin-ui to refund-ui's Settings tab (`/refund/settings`, shown with `rate:read` or `settings:read`) (see docs/adr/20260720-mileage-rate-model-snapshot-admin-ui-composition.md)
- [20260720] `MileageRate` is its own append-only, self-auditing table — same DB-level `BEFORE UPDATE/DELETE` immutability trigger as `refund_audit_entry` (ADR 20260716-immutable-financial-audit-trail-refund/0022), no separate audit table since every AC-5.1 field already lives on the row itself; never extend `RefundAuditEntry` for a non-request-scoped record, give it a sibling table with the identical trigger mechanism instead (see docs/adr/20260720-mileage-rate-history-self-auditing-table.md)
- [20260720] Mileage rate precision: store `ratePerKmMicros` (integer micros of the major unit), compute `amountCents = roundHalfUp(km × ratePerKmMicros / 10_000)` — round exactly once, at compute time, with one canonical rule mirrored (and test-vector-shared) between refund-api and refund-ui; never `Decimal`/float for the rate, extending 007's integer-minor-unit money posture (see docs/adr/20260720-mileage-rate-money-precision-integer-micros.md)
- [20260721] Self-approval segregation-of-duties: opt-in `{key:"self-approval",match:"deny"}` attribute on `request:approve` only (catalog-only change), enforced inline in refund-api's approve decide path with a distinguishable 403 (`code:self_approval_forbidden`) BEFORE the entity-404/status-409 gates — a deliberate exception to ADR 20260703-jwt-resource-server-remote-jwks/0014's "not yours = 404"; denials are logged (`refund.self_approval_denied`), never a new `RefundAuditEntry` action; subject to ADR 20260713-authz-hand-rolled-rbac-abac-epoch-claims/0015's widest-wins union (a second unconditioned approve grant unions the restriction away) (see docs/adr/20260721-self-approval-condition-and-403-exception.md)
- [20260722] Refund settings store: append-only, self-auditing `refund_setting` key/value table, current value derived latest-per-key, same `BEFORE UPDATE/DELETE` immutability trigger as `MileageRate` (ADR 20260716-immutable-financial-audit-trail-refund/0024) — never `RefundAuditEntry` (requestId is NOT NULL, settings aren't request-scoped); no-op saves suppressed by read-before-append; the reusable extensible-config pattern for future admin-governed, non-request-scoped settings in the suite (see docs/adr/20260722-refund-settings-append-only-self-auditing-store.md)
- [20260722] New global `settings` catalog resource (`read`/`manage`, unconditioned) — deliberately NOT a reuse of `rate:manage` (ADR 20260720-mileage-rate-model-snapshot-admin-ui-composition): a distribution mailbox is not a rate, and conflating them would make the two admin surfaces un-separable/un-auditable in isolation; enforced server-side in refund-api on BOTH read and write (unlike `rate`'s deliberately-ungated employee-facing `GET /rates/effective`) — a non-holder must not even learn the mailbox exists (see docs/adr/20260722-settings-catalog-permission-config-not-rate.md)
- [20260722] Batch email recipient now resolves LIVE from `refund_setting` at every send/resend — **amends ADR 20260719-refund-batch-signed-link-email-delivery** (its compile-time `recipientEmailSnapshot` freeze is dropped; the column is repurposed to nullable per-attempt delivery provenance; `compileBatch` drops its recipient param entirely); unconfigured at send/resend → `422` + `code:"accounting_distribution_email_unconfigured"` + `emailStatus:"blocked_unconfigured"`, distinguishable from an ordinary Resend outage (still best-effort `200`+`"failed"`, ADR 20260714-notify-api-email-channel-service-trust); compile and mark-paid are unaffected either way (see docs/adr/20260722-batch-email-recipient-live-resolution-amends-0021.md)
- [20260803] Suite version surfacing splits in two: the umbrella `operai` version reaches the shell build via a generated, committed in-tree file (`shell/src/lib/suiteVersion.generated.json`, written by `scripts/version.mjs` at umbrella-bump time) — never a cross-directory read of the root `package.json`, which would contradict the very reason `lerna.json` (not `workspaces`) enumerates Changesets packages; each remote gains a new federated `./version` export, dynamically imported by the shell's About modal and raced against a timeout — a remote predating this change must degrade silently, never block or throw the modal, the reusable rule for every future shell↔remote seam (see docs/adr/20260803-suite-version-generated-file-federated-export.md)
- [20260804] Employee address is an `auth`-owned identity/profile attribute, stored in a 1:1 `employee_address` table — an explicit, reasoned departure from ADR 20260720-mileage-rate-model-snapshot-admin-ui-composition (which kept refund-domain data out of `auth`); the boundary test is "attribute of the person vs. data about a domain transaction"; `NOT NULL` on the 1:1 table expresses the all-four-or-none required-component group, `formatted` is derived on read and never stored (ADR 20260714-invitation-lifecycle-derived-expiry-state/ADR 20260719-refund-batch-pdf-generation-pdf-lib lineage); the admin gate reuses the existing `admin` role / `requireAdmin` with NO new catalog permission — the deliberate counterpoint to ADR 20260722-settings-catalog-permission-config-not-rate (see docs/adr/20260804-employee-address-auth-identity-attribute-1to1-table.md)
- [20260804] Google Places API (New) is called browser-direct from admin-ui with a referrer-restricted key — never proxied through `auth` (identity service must never carry a third party's latency on the suite's critical path); a federated remote's referrer restriction must list the SHELL's origin, not the remote's own; use `locationBias` for regional preference, never `includedRegionCodes` (a restriction, would violate AC-2.4); silent graceful degradation is the standing posture for every optional third-party enrichment in the suite (see docs/adr/20260804-google-places-browser-direct-referrer-restricted-key.md)
- [20260804] The suite runs TWO tiers of audit assurance: Tier 1 (DB-level immutable trigger, ADR 20260716-immutable-financial-audit-trail-refund/0024/0027) for financial/governance records, Tier 2 (application-level only) for `auth`'s `audit_log` — decided by the user at specs/20260803-employee-address's plan gate (2026-08-04) when address changes extended `audit_log` to personal data; AC-5.2 was amended to match the code, not the reverse; regression tripwire is `auth/src/authz/audit-immutability.contract.test.ts` (test/fixture teardown exempt); raising `audit_log` to Tier 1 requires first dropping `AuditLog.actorUserId`'s `ON DELETE SET NULL` FK (an FK-initiated SET NULL is an UPDATE a BEFORE UPDATE trigger would abort, silently turning SetNull into Restrict) plus reworking six test/fixture teardown paths — do not assume ADR 20260716-immutable-financial-audit-trail-refund's "reusable pattern" extends to `audit_log` (see docs/adr/20260804-two-tier-audit-assurance-auth-audit-log-application-level.md)
- [20260804] The shell may own identity-scoped, non-tool screens — a new un-gated `/account` route ("My profile"), child of `shellRoute` with no `beforeLoad` guard and absent from `TOOLS`, extends ADR 20260709-suite-frontend-module-federation's "shell owns chrome + session" and mirrors ADR 20260713-notification-center-standalone-service-shell-seam's `/notify` placement; the rule: any screen every signed-in user must reach regardless of app-access grants belongs in the shell, never a gated remote (see docs/adr/20260804-shell-identity-scoped-non-tool-screens-account-route.md)
- [20260807] Third-party app-access lookup (`auth POST /authz/app-access-check`) is a decision endpoint, not a fact endpoint, on the forwarded-caller-JWT model — returns `{eligible}` only (both negative causes byte-identical), caller-gated on holding `(appId,"access")`, equalised query path + dual response floors + the suite's first rate limiter; an internal shared token was explicitly rejected (unattributable, un-rate-limitable, new secret on the identity service) (see docs/adr/20260807-third-party-app-access-decision-endpoint-forwarded-jwt.md)
- [20260807] Record-level sharing (per-record ACL) is a new access primitive owned by the resource server that owns the record — `estimai-api`'s `estimate_collaborator` table, never expressed in `auth`'s catalog; the rule: role/attribute rules live in `auth` (ADR 20260713-authz-hand-rolled-rbac-abac-epoch-claims/0014), per-record grants live in the owning app; `estimai-api` deliberately does NOT become an authorization-enforcing resource server and keeps no hard runtime dependency on `auth` for its read/write path (see docs/adr/20260807-record-level-acl-resource-server-owned-access-primitive.md)
- [20260807] Denial taxonomy for shared records narrows ADR 20260703-jwt-resource-server-remote-jwks's blanket "not owned = 404" — 403 (`insufficient_access`/`owner_only`) when a relationship exists but the level is insufficient, 404 only when no relationship exists at all; mirrors ADR 20260716-refund-api-authorization-enforcing-resource-server's capability-vs-record split, second deliberate exception to ADR 20260703-jwt-resource-server-remote-jwks after ADR 20260721-self-approval-condition-and-403-exception's self-approval 403 (see docs/adr/20260807-denial-taxonomy-shared-records-403-vs-404.md)
- [20260807] Optimistic concurrency via integer `version` + REQUIRED `If-Match`/`ETag` CAS on every `estimai-api` write — **amends ADR 20260703-estimate-persistence-jsonb-document**, superseding its accepted last-write-wins posture (persistence shape itself — JSONB document, size guard, deep-equal fidelity — is untouched); `updatedAt`-as-precondition and an opaque content-hash ETag were rejected on correctness/cost grounds; absent/malformed precondition → 428, mapped to the same "reload" UX as 409 (see docs/adr/20260807-optimistic-concurrency-version-if-match-cas-amends-0004.md)
- [20260807] Display identity for a shared estimate's owner/collaborators is resolved LIVE from `auth POST /authz/users/identities` (id-keyed, ≤100, no email/search) by `estimai-api`, never denormalised — the only way to satisfy AC-10.5's "never stale identity implying an active account"; fails SOFT to `status:"unknown"`, in explicit, named contrast to ADR 20260807-third-party-app-access-decision-endpoint-forwarded-jwt's fail-CLOSED authorization path in the same service (see docs/adr/20260807-live-identity-resolution-by-id-fail-soft.md)
- [20260807] `estimai-api` pushes collaborator grant/removal notifications through notify-api's `/system/notifications`, best-effort; its caller authentication is superseded by 0049, which built the scoped service credentials this ADR committed to (see docs/adr/20260807-estimai-api-third-notify-internal-token-holder.md)
- [20260811] Typed-query autocomplete matches CLIENT-SIDE over a server-projected, pre-ranked personal corpus — `refund-api`'s parameterless `GET /line-suggestions` ships the whole ranked corpus once per composing session and the typed motivo text NEVER leaves the browser, making "no new log/store of motivo text" true by construction and leaving no caller-controlled selector to attack (no IDOR, no injection surface); corpus is memory-only + `Cache-Control: no-store` (ADR 20260607-jwt-in-memory-never-web-storage extended from the JWT to personal data) and derived on read with no trip table and no cron (ADR 20260714-invitation-lifecycle-derived-expiry-state); text folding lives in application code mirrored api/ui with shared canonical vectors (ADR 20260720-mileage-rate-money-precision-integer-micros) — never a Postgres `unaccent`/FTS/`pg_trgm` dependency; the server still fails closed (ADR 20260716-refund-api-authorization-enforcing-resource-server) while only the client degrades silently (ADR 20260804-google-places-browser-direct-referrer-restricted-key); escalate to a per-query endpoint if the 200-signature cap needs raising, the corpus stops being per-user, or ranking becomes query-dependent (see docs/adr/20260811-client-side-autocomplete-server-projected-corpus-app-code-folding.md)
- [20260811] A derived projection over data an existing grant ALREADY authorises reuses that gate — the new route is gated on the existing `request:read` with zero `auth`/catalog/seed change, via the **reconstructibility test** ("could a holder of the existing grant rebuild this output by hand? then a new permission withholds nothing and lies about a control that does not exist"), the third branch after ADR 20260722-settings-catalog-permission-config-not-rate (different subject → mint) and ADR 20260804-employee-address-auth-identity-attribute-1to1-table (same authority + subject → reuse); the handler **ignores the grant's conditions entirely** and scopes unconditionally to the verified JWT `sub`, so ADR 20260713-authz-hand-rolled-rbac-abac-epoch-claims's widest-wins union can never widen a self-scoped personal-data read (an unconditioned `request:review` holder still gets only their own lines) and ADR 20260716-entity-scoped-abac-refund-api's entity predicate is deliberately not consulted; capability-absent is 403 with no 404 branch at all (no record is addressed, so ADR 20260703-jwt-resource-server-remote-jwks/0037's taxonomy does not engage); never apply the test to a cross-user aggregate or a shared/team corpus — that fails the premise and needs its own permission (see docs/adr/20260811-derived-projection-reuses-existing-gate-reconstructibility-test.md)
- [20260908] The per-request archive export gives `refund-api` permission to READ attachment bytes — a bounded, SINGLE-caller departure from ADR 20260716-eu-object-storage-refund-attachments's never-proxy rule (proxying a file a client asked for is still forbidden; reading one to compose a derived document refund-api authors itself is now allowed, the same category ADR 20260719-refund-batch-pdf-generation-pdf-lib's batch PDF already occupied for writes); memory is bounded by a new `MAX_EXPORT_RECEIPT_BYTES` checked from the DB's `sizeBytes` BEFORE any download (nothing else bounds it — attachments-per-request is uncapped); a receipt that cannot be embedded fails the WHOLE export with a 502 and no placeholder page (the inverse of the suite's usual fail-soft posture — an archive is never re-checked, so a silently incomplete one is worse than a refusal); approved/**rejected**/paid only (409 otherwise — draft/submitted are still MOVING, whereas rejected is terminal and is the document a disputing employee most needs; a rejected export shows the motivation and NO approved figure anywhere, since a reviewer can set line totals before rejecting); deliberately NOT PDF/A and the reason is recorded — copied receipt pages from arbitrary user PDFs break conformance unfixably, so PDF/A-3b with receipts as embedded FILES is the named path and its trigger; no new catalog permission via ADR 20260811-derived-projection-reuses-existing-gate-reconstructibility-test's reconstructibility test, every denial 404; generated per call and never stored, unlike the batch PDF; escalation trigger — a SECOND `getObject` caller revisits this ADR rather than quietly extending it (see docs/adr/20260908-request-archive-export-refund-api-reads-attachment-bytes.md)
- [20261006] The fourth notify caller (`inventory-api`) gets a scoped, short-lived service JWT — `auth POST /system/service-token` (client-credentials against a per-client `SERVICE_CLIENTS` entry, identical 401, rate-limited) mints a 5-minute RS256 JWT `sub="system:inventory-api"`, `aud=SERVICE_AUDIENCE` (distinct from `AUTH_AUDIENCE`), `scope="notifications.push"`, verified by `notify-api` via the existing JWKS; rejected: forwarding the acting user's JWT (an employee with no capability triggers the push), a keypair per service with multi-JWKS trust, and a prerequisite spec migrating all callers first; extended to every caller by 0049 (see docs/adr/20261006-scoped-service-jwt-fourth-notify-caller.md)
- [20261006] A gated tool remote may expose a second, UNGATED federated entry mounted at a shell-owned route when the screen is identity-scoped (ADR 20260804-shell-identity-scoped-non-tool-screens-account-route's test) — `inventory-ui` exposes `./App` (gated), `./MyDevices` (ungated) and `./version`, the shell adds an un-guarded `/devices` child of `shellRoute` absent from `TOOLS` (the `/notify` shape, first applied to a remote that also has a gated entry) plus a "My devices" UserMenu link, and `inventory-api`'s `/me/*` routes need only a valid JWT, skip authz middleware and scope every query to the verified `sub` (ADR 20260811-derived-projection-reuses-existing-gate-reconstructibility-test posture, not-yours 404, no price/ledger fields); both halves (ungated route AND self-scoped API) are required; rejected: a shell-native AccountScreen-style screen (tool business logic in the shell, against ADR 20260713-notification-center-standalone-service-shell-seam), granting everyone `inventory:access` (breaks specs/20261006-hardware-inventory AC-9.6), and a fifth remote for one screen (see docs/adr/20261006-ungated-second-federated-entry-of-a-gated-remote.md)
- [20261006] Depreciation is derived on read for open years and snapshotted, immutably, only when a fiscal year is closed — an asset stores only entity/purchase date/price in integer cents, its rule is the latest `depreciation_rule` effective at purchase date (resolved on read like mileage rates, no FK), the schedule is a pure `schedule()` with one round-half-up rule and the remainder in the final year, closing writes immutable `fiscal_year` + `asset_year_figure` rows (Tier 1 triggers; row existence IS the closed state, no reopen; imported history uses the same rows as the anchor), and every dated write plus the close takes `pg_advisory_xact_lock` on the entity; rejected: persisting each asset's whole schedule at registration, computing everything live with no snapshot, and a 31-December materialisation cron (see docs/adr/20261006-depreciation-derived-on-read-closed-years-snapshotted.md)
- [20261006] A list-of-people read is a fact endpoint, acceptable only behind a named capability whose holders have a business need to pick a person — `auth GET /authz/users/directory` returns active `{id,name,email,entity}` (both entities, name-sorted, no pagination) on the forwarded-caller JWT, gated on the `inventory` catalog's `asset:manage`, rate-limited, called directly by `inventory-ui` with `inventory-api` keeping no copy; it narrows ADR 20260807-live-identity-resolution-by-id-fail-soft (which stays in force for `/authz/users/identities`) for that one audience only, and each further consumer is added to the gate deliberately; rejected: an exact-email decision endpoint (ADR 20260807-third-party-app-access-decision-endpoint-forwarded-jwt style), reusing `requireAdmin` `GET /admin/users`, proxying/caching the list in `inventory-api`, and adding search/email to `/authz/users/identities`; escalation trigger: a second consuming app or a user count that makes an unpaginated list unreasonable ; amended by ADR 20261105-handoff-take-and-purchase-order-receive-capabilities-auth-holders-listing-amends-0047 for the separate `handoff:take`-gated holders listing, which may carry the `unconditioned` bit (see docs/adr/20261006-user-directory-endpoint-capability-gated.md)
- [20261013] `auth` is both the issuer of service credentials and a notify-api caller (invitation emails), so it mints its own credential IN PROCESS instead of calling its own `POST /system/service-token` — `sub="system:auth"`, `aud=SERVICE_AUDIENCE`, scope `emails.send`, same better-auth signer and 300 s lifetime, one claim/sign function shared with the endpoint, signer injected in `src/index.ts`; the client id `auth` is RESERVED (a `SERVICE_CLIENTS` entry named `auth` refuses to start, otherwise the holder of that entry's secret could mint tokens indistinguishable from `auth`'s own); rejected: loopback HTTP to its own endpoint with its own client secret (extra hop, spends the endpoint's rate limit, a secret that proves nothing because the verifier is the holder), and keeping the shared token for `auth` alone (it could never be retired, specs/20261013-notify-service-credentials US-5) (see docs/adr/20261013-auth-mints-own-service-credential-in-process.md)
- [20261013] Every notify-api caller authenticates as itself and the shared token is retired — `auth`, `refund-api`, `estimai-api` and `inventory-api` use scoped 5-minute service JWTs, one scope per capability (`notifications.push`, `emails.send`; estimai-api and inventory-api push only, auth email only, refund-api both), push origin bound per client, one notify-api middleware guards both `/system` routes and logs `caller=<sub>`; retirement is THREE pushes (notify-api and auth accept the new mechanism → callers switch, verified from the caller log → a person deletes the variable from notify-api, the point of no return, undone by restoring it → legacy code, env-doctor, infra and docs removed), because one push redeploys every Railway service in no fixed order; **supersedes the shared-token parts of ADR 20260714-notify-api-email-channel-service-trust, ADR 20260716-system-notifications-cross-user-trigger and ADR 20260807-estimai-api-third-notify-internal-token-holder** and completes ADR 20261006-scoped-service-jwt-fourth-notify-caller's named follow-up; rejected: one scope for both capabilities, a single push, a caller-side fallback to the shared token (keeps it alive, hides a misconfigured client), and per-template binding of the email scope (deferred; trigger: a client that should send only some templates) (see docs/adr/20261013-all-notify-callers-scoped-credentials-shared-token-retired.md)
- [20261031] The design system becomes a shared React library, `@operai/ui` in `operai-ui/`, that every frontend compiles FROM SOURCE via a Vite alias + `resolve.dedupe: ['react','react-dom']` + tsconfig `paths` (no build, no publish, no workspace, one React under the MF singleton); `tokens.css` moves into it and `shell/src/styles/tokens.css` becomes a one-line `@import` so `shell/tokens.css` keeps working; components render only library classes (no utilities, no inline colours) and take all copy as props; apps keep thin adapters that bind copy and e2e test ids; adoption is app by app (refund-ui first); rejected: pnpm `link:`/`file:` (second or missing React on Vercel, stale snapshot), a workspace (breaks per-app installs), exposing components via Module Federation (untyped runtime coupling), a private registry (publish step, credentials) (see docs/adr/20261031-shared-ui-library-consumed-as-source.md)
- [20261031] One styling dialect in every frontend: tokens are CSS custom properties defined once in `operai-ui/src/styles/tokens.css`, mapped by Tailwind v4 `@theme inline` (utilities read `var(--x)`, one definition per token, default palette removed), reaching elements ONLY as token utilities (`text-soft`, `bg-org/10`) or library component classes; inline `style` only for runtime values; enforced by `operai-ui/eslint/design-tokens.ts` in every app (no `var(--` in TS, no colour in `style`, no arbitrary colour classes); remotes' standalone `index.css` import the library tokens instead of copies (supersedes the ADR 20260709-suite-frontend-module-federation addendum's sync-the-copy rule); the inline-`var()` dialect of refund/admin/notify/inventory rested on a premise the ADR 20260709-suite-frontend-module-federation single-sheet addendum had already removed; rejected: inline vars everywhere (no variants), CSS Modules / zero-runtime CSS-in-JS (second toolchain), runtime CSS-in-JS, per-remote prefixed Tailwind sheets (the federation-pure escape hatch — trigger: a remote deploying from another repo or cadence) (see docs/adr/20261031-one-styling-dialect-token-utilities.md)
- [20261101] The CRM is a sixth tool (`crm-api` + `crm-ui`) whose reads are open to every `crm:access` holder — a client relationship is team knowledge — while deal writes need entity-scoped `deal:manage` and erasing a contact needs `contact:erase`; a deal write outside the caller's scope is a 403 `out_of_scope`, NOT a 404, because the same caller can read the deal (ADR 20260807-denial-taxonomy-shared-records-403-vs-404's branch, deliberate contrast with refund/inventory's 404); company/contact/deal writes use ADR 20260807-optimistic-concurrency-version-if-match-cas-amends-0004's If-Match CAS; owners/assignees are auth ids resolved live (fail soft) and checked active on write (fail closed); rejected: entity-scoped reads, one permission for all, per-record ACLs, CRM tables in estimai-api (see docs/adr/20261101-crm-tool-shape-and-authorization.md)
- [20261101] The user directory's second consumer: the `crm` catalog's `deal:manage` is added to `DIRECTORY_GATE_PERMISSIONS` (ADR 20261006-user-directory-endpoint-capability-gated's escalation trigger) for the CRM owner/assignee pickers — deliberately NOT `crm:access` or `contact:erase`; endpoint shape/population/rate limit unchanged, crm-api keeps no copy; a non-holder's records default to themselves and the UI shows the owner read-only on 403 (see docs/adr/20261101-user-directory-gate-widened-to-deal-manage.md)
- [20261101] CRM money is its own permission: the `crm` catalog's `deal:financials` (unconditioned; seeded to `admin` and `sales`, NOT to the new `crm-technical` role = `crm:access` only); crm-api OMITS — never zeroes — deal `amountCents`/`currency`/`notes` and pipeline `totals` for a caller without it, offers and entity profiles require it, an attachment is downloadable without it only by its uploader, `GET /scope` reports `financials`; `deal:manage` without `deal:financials` is unsupported (seed never creates it, every money route refuses it); rejected: UI-only hiding, a read-only technical role, per-deal visibility, entity-scoped financials (see docs/adr/20261101-crm-financial-visibility-permission.md)
- [20261101] `auth POST /authz/app-access-check` also answers by `{ appId, userId }` (exactly one of email/userId; same caller gate, limiter, byte-identical negative and timing floor; probe `id = $1 AND deletedAt IS NULL`) and `GET /authz/users/directory` takes an optional `?appId=` narrowing to holders of `(appId,"access")` — `crm-api` knows only auth ids and the pickers must offer only people who can open the CRM; amends ADR 20260807-third-party-app-access-decision-endpoint-forwarded-jwt and ADR 20261006-user-directory-endpoint-capability-gated, same gate so the audience does not widen (see docs/adr/20261101-app-access-check-by-user-id-and-directory-app-filter.md)
- [20261101] An email notice is addressed by user id: a caller sets `email: true` on notify-api's `POST /system/notifications` (and must hold `emails.send` as well as `notifications.push`), and notify-api resolves the active user's address at send time from a new auth endpoint `POST /system/users/contact` (one user per call, service JWT with the new scope `users.contact` held only by `system:notify-api`, rate-limited, logs no id or address) — no copy kept, a deactivated user gets nothing, the generic English `notification_notice` template is built from the notification itself and is unreachable through `/system/emails`; best effort with `emailStatus` sent/failed/skipped, the in-app row always stands; rejected: crm-api looking addresses up itself (a technician lacks `deal:manage`, every tool would repeat it), granting `users.contact` to crm-api, a synced address copy in notify-api, a batch lookup (see docs/adr/20261101-notify-api-resolves-email-notice-address-from-auth.md)
- [20261102] crm-api reads its own bucket's object bytes to build an offer — the bounded-read rule of ADR 20260908-request-archive-export-refund-api-reads-attachment-bytes, second caller: the deal PDFs a user appends as annexes (≤ 5, total `sizeBytes` ≤ 20 MiB checked from the DB BEFORE any `getObject`) and the entity's letterhead PDF (≤ 5 MiB, key must match `letterheads/<entity>/<uuid>.pdf` before it is read or deleted); proxying a requested file stays forbidden (ADR 20260716-eu-object-storage-refund-attachments) and downloads stay presigned GETs; an unreadable or non-PDF file fails the WHOLE generation with 422 `attachment_unreadable` naming it (no placeholder, the rolled-back transaction keeps the offer number); escalation trigger — a third service reading bytes, a file the user did not choose, or > 25 MiB per request (see docs/adr/20261102-crm-api-reads-attachment-bytes-for-offer-annexes.md)
- [20261104] Visibility by relationship to the record, never by role, and a read of your own data must not hang on a remote authority — meetings content opens only for creator / Operai participant / opted-in host reader (anything else 404, identical to nonexistent); no role (admin, `meeting:erase`) ever reads content; `selfScoped` reads work without `auth`, every create/generate/ask/edit is `capability(...)` live + fail closed; deletion of your own data needs no grant; ungated `./MyMeetings` AND self-scoped API both required *Amended 2026-12-18 (owner): `./MyMeetings` is retired; the shell's `/my-meetings/$` only redirects to `/meetings/<rest>` (old links keep working), every generated link is `/meetings/m/<id>`, and a person who can open a meeting but lacks `meetings:access` has no page for it any more (the self-scoped API is unchanged), accepted because every employee holds the grant by default.* (see docs/adr/20261104-meetings-tool-shape-visibility-by-participation.md)
- [20261104] A cross-service "may this user…" question is asked as the USER, a state push is sent as the SERVICE, and a replicated state must survive reordering — meeting host `resolve` forwards the caller's JWT and fails closed for every grant (soft only for labels); `notices` use scope `host-notices.send`, a strict content-minimal body, per-meeting `seq` and an outbox (manual retry for linked/changed, until-delivered for unlinked/deleted, null title on removal so nothing outlives a delete); hosts are registry data, never a branch (see docs/adr/20261104-meeting-host-contract-resolve-and-notices.md)
- [20261104] A cross-app UI seam must not let the other side's code failure become the host page's failure — hosts embed Meetings via `shell/extensions` `HostExtension` (props = three strings) with 5 s timeout + error boundary + the host's own fallback, and import the seam dynamically; coarse domain widgets only, NOT precedent for shared primitives (ADR 20261031-shared-ui-library-consumed-as-source stands) (see docs/adr/20261104-host-extension-federated-panel-through-the-shell.md)
- [20261104] User content must never leave the permitted jurisdiction or be retained by a processor through a change we did not make in code — every hop (storage, transcription, LLM, any future one) is verified at STARTUP (exit 1): EU/CH regions, retention settings (unreadable = refuse), no fake provider in production, model id pinned, a model change needs a green eval; the provider choice (Azure Speech + Bedrock) is superseded by 0069 (see docs/adr/20261104-meetings-ai-providers-eu-zero-retention.md)
- [20261104] User-requested work must be neither lost nor left looking pending, and time-based state must never depend on a writer — Postgres `meeting_job` queue (SKIP LOCKED, lease, `attemptId` re-check at commit, enqueue in the same transaction) runs asked-for work only; every time-derived state (interrupted, expired, stale, stuck-pending reads failed) stays derived on read, never swept (ADR 20260714-invitation-lifecycle-derived-expiry-state boundary) (see docs/adr/20261104-durable-job-runner-work-queued-state-derived.md)
- [20261104] A deletion promise must hold when our code is not running, and a storage setting must not quietly undo it — audio expires by a bucket-wide 29-day lifecycle rule verified at startup (no prefix filter, versioning not enabled, else refuse), lazy delete on read, explicit deletes remove the bucket prefix FIRST (503 and nothing changed on failure); backups of transcripts are an open gap (R7) (see docs/adr/20261104-audio-retention-bucket-lifecycle-verified-at-startup.md)
- [20261104] Reading user-supplied bytes through our own process needs a ceiling, an allowlist and isolation, and the reason must not widen — meetings-api is the THIRD byte reader (ADR 20260908-request-archive-export-refund-api-reads-attachment-bytes/0057): only `prepare_audio` and the upload probe, ≤ 500 MiB streamed to disk, demuxer allowlist authoritative only on the LOCAL file (`-protocol_whitelist file`; the URL probe is an early reject, a scheme list does not bound hosts), `-format_whitelist` on every input, output caps (`-t`, `-fs`) that fail as `too_long`, non-root, minimal child env, timeouts, keys fixed server-side; a FOURTH reader, a file the user did not choose, or a new media type revisits this ADR (see docs/adr/20261104-meetings-api-reads-audio-bytes-third-reader.md)
- [20261104] A message crossing a service boundary must be rendered in the READER's language, and a new field must reach every surface that renders it — notify-api `/system/notifications` takes optional `it: {title, body}`, stored, returned by list AND SSE, picked by notify-ui and `ToastHost` from `<html lang>` with English fallback; no per-user language on the server (see docs/adr/20261104-bilingual-system-notifications.md)
- [20261104] A gate defined by a permission is only as narrow as that permission's holders — `meetings:access` joins `DIRECTORY_GATE_PERMISSIONS` (third consumer after 0053/0055), so with the default employee grant (0068) EVERY employee can list every active user; the user accepted this explicitly at the plan gate; participants are re-validated server-side as active (fail closed); any new default grant must first enumerate the gates that list the permission (see docs/adr/20261104-user-directory-gate-meetings-access.md)
- [20261104] Untrusted text is never instructions and model output is never trusted structure — transcripts are escaped and delimited as quoted data, output is one offered, unforced tool whose reply is accepted only as exactly one schema-valid call (else `invalid_output`, one resample, then `failed`; text/thinking discarded unread — the guarantee is our validation, not a provider mechanism, amended 2026-11-05) with no actionable tools, the server renders headings/order/count and drops uncited or unknown citations, invalid output is `failed` never partial, rendering is plain text (no links/images), whole record in context with no embeddings store; injection evals are a release and model-change gate (ReviewAI/ProposAI inherit) (see docs/adr/20261104-ai-output-structured-validated-plain-text.md)
- [20261104] A default grant silently widens every gate that lists its permission — `employee` gets `meetings:access` (the suite's FIRST default grant, explicit departure from specs/20260713-auth-roles-permissions, accepted by the user at the plan gate); `template:manage`/`meeting:erase` stay `admin`-only and pinned by a seed contract test; not a template for tools reading shared business data; the auth re-seed deploys first (see docs/adr/20261104-default-employee-grant-meetings-access.md)
- [20261105] Meetings AI on Google Cloud, with every retention setting either read at startup or signed off — a processor's intermediate storage (staging bucket, soft-delete window, operation store, logging toggle) is a retention decision of its own and its default is often long; whatever the vendor exposes is verified (exit 1 when wrong or unreadable), whatever it does not is a named sign-off with an owner, never implicit: Chirp 3 BatchRecognize (`eu`) through a transient EU GCS bucket (1-day lifecycle, soft delete 0, deleted at attempt start/in `finally`/before any DB change on user deletion) + Claude on Vertex `eu` multi-region (never `global`, no Fable/Mythos, no caching); user-accepted exception 2026-11-05: Google may keep the async transcript ~5 days; supersedes 0061's provider choice (see docs/adr/20261105-meetings-ai-providers-google-cloud-eu.md)
- [20261105] Never assert that two independently labelled things are the same — long recordings are transcribed in parts and parts overlap and a label joins the previous part's only on text evidence (≥ 20 matched words with mutual ≥ 80 % agreement, never by position, number, voice matching or the audio; a silence in the overlap no longer refuses), otherwise it stays separate and the creator can separate a joined one (a false merge reaches every summary invisibly, a false split costs one rename; amended 2026-11-05 and 2026-11-09 after a production recording joined 0 of 9 labels); the same shape applies to any labels, ids or clusters joined by position across files, batches or meetings (see docs/adr/20261105-meetings-transcript-parts-speaker-labels-per-part.md)
- [20261105] Access is decided where a principal comes into being, never after — only a live pending invitation (verified email) or the bootstrap admin creates a user, and both only for an allowed-domain email, in better-auth `user.create.before`; an outside-`ALLOWED_SIGNUP_DOMAINS` email (welld.ch, welld.it) is refused even with an invitation; everyone else is recorded in a separate `access_request` waiting list that grants nothing, and approving it creates an invitation via specs/20260713-user-invitations (never a user, no second activation path); a new user-creating path (import, SSO, test endpoint) must be deliberate and listed, and no test exemption goes inside the gate; amends specs/20260713-auth-roles-permissions AC-6.3 and specs/20260713-user-invitations Non-goals (see docs/adr/20261105-access-only-by-invitation-waiting-list.md)
- [20261105] A best-effort notice must not block, undo or leak through the action it announces — `system:auth` gains `notifications.push` bound to origin `admin` (amends ADR 20261013-auth-mints-own-service-credential-in-process/0049 "auth: email only") to notify every effective admin of a new access request, in-app plus `email: true` (notify-api resolves addresses, ADR 20261101-notify-api-resolves-email-notice-address-from-auth; auth sends none), not awaited by the sign-in, failures logged; a new scope ships with its origin binding, and any other origin revisits the ADR (see docs/adr/20261105-auth-pushes-admin-notifications.md)
- [20261105] A state written in two places drifts, and a state replicated by messages must survive loss, repetition and reordering — an estimate is finished only when closed in EstimAI (owner/editor, If-Match, read-only until reopened); estimai-api pushes a content-free notice `{estimateId, event, version, at, byUserId}` to crm-api `POST /system/estimate-notices` with its service JWT (new scope `estimate-notices.send`, ADR 20261006-scoped-service-jwt-fourth-notify-caller/0049), best effort; crm-api accepts only `system:estimai-api`, applies under a row lock only a newer version (`estimaiVersion`, reset on relink), completes or reopens the task and notifies; the CRM's own Mark ready/Reopen are removed, the override stays (since 2026-11-13 open to whoever manages the deal's entity, not only admins); a second follower, content in the notice or guaranteed delivery revisits it (see docs/adr/20261105-estimai-closes-the-estimate-crm-follows.md)
- [20261105] A transcript that cannot be proven complete says where it may not be — a silent omission by a producer that reports success is read downstream as a complete record (and absence as fact): detect probable gaps from an independent signal (audio energy vs the word timeline), mark final gaps (the per-part retry is suspended, tries = 1, because the provider returned byte-identical results 8 of 8 times; revisit under O15 only with DIFFERENT audio; a repetition never flags a part; duplicates removed same-speaker within a part) and have the SERVICE write the caveat on every derived artefact (summary, answer, copy); empty-with-gaps is `failed` `speech_not_transcribed`, never "no speech"; any new consumer of a transcript must carry the gaps; the gap bound is 60 s and the creator can mark a range "no speech here" after listening, which withdraws the service's caveats (amended 2026-11-09) (see docs/adr/20261105-meetings-transcript-completeness-detect-retry-mark.md)
- [20261108] A privilege for looking must not become a dependency of, or a write path through, the ordinary path — estimai-api enforces ONE catalog permission, `estimate:read-all` (unconditioned, seeded to `admin` only), resolved live from `auth GET /authz/resolve` ONLY on the oversight path (`GET /estimates?whose=all`: 403 `oversight_required`, 503 `authz_unavailable`; `GET /estimates/{id}` only when no owner/collaborator relationship: 200 `access:"oversight"` else 404); own/shared estimates never call `auth`; any write route answers a holder 403 `oversight_read_only` (404 if the check fails); `oversight` is a wire value, never stored or a collaborator level; an existing level always wins; amends 0036, narrows 0037; rejected: `estimate:view`, `requireAdmin`, admin as implicit editor, enforcing every route; revisit for oversight writes, conditioned oversight or > ~500 estimates (see docs/adr/20261108-estimai-oversight-permission-amends-0036.md)
- [20261108] A fact about a record is stated only by its owner, and a copy kept by messages must survive loss, repetition and reordering — crm-api pushes `{estimateId, dealId, event: linked|unlinked, at}` to estimai-api `POST /system/deal-link-notices` (service JWT, scope `deal-link-notices.send`, `sub` must be `system:crm-api`) for the EstimAI "Deal" badge; EstimAI stores only `crmDealId`/`crmLinkAt` and never learns deal content; one conditional update applies only a newer `at` (equal: unlinked wins; unlink clears only the same dealId), ordered by the CRM clock because there is one replica and at most two events per link; best effort, never fails the CRM action, repaired by the re-runnable `crm-api/scripts/backfill-estimate-links.ts`; any future deal deletion MUST send `unlinked`; grant the scope in production `SERVICE_CLIENTS` only AFTER the new auth is live (an unknown scope stops auth); a second replica, a relink path, deal content or guaranteed delivery revisits it (see docs/adr/20261108-crm-pushes-deal-links-to-estimai.md)
- [20261110] When a provider's per-request limit forces a split that the product then repairs by guessing, change the limit, not the repair — meetings transcription moves from Chirp 3 (20 min per request, 10-minute parts, labels restarting per part: 9 labels for 2 people) to `gemini-3.8-flash` on Vertex AI `eu` (never `global`), model pinned in code, a meeting up to 30 minutes in ONE request (longer: 30-minute overlapping parts through the unchanged detector and stitcher), audio inline, temperature 0 + response schema, the reply accepted only as exactly `[{start,end,speaker,text}]` (one resample, then refused), segment times trusted only when ordered and inside the part, the prompt never states a speaker count, request-response logging checked off at startup for the model too; gap detection is weaker (segment-level times); Chirp 3 kept behind `MEETINGS_TRANSCRIBER=chirp`; rejected: AssemblyAI/Speechmatics/Gladia (new processor), Gemini 3.5 Transcribe (15 min per file), self-hosted Whisper+pyannote (voice embeddings, AC-6.17); supersedes 0069's transcription provider (see docs/adr/20261110-meetings-transcription-gemini-on-vertex-eu.md)
- [20261110] Something running on the person's behalf must never become invisible because the code that draws it failed — a remote may ask the shell for a FLOATING SLOT that survives navigation (`openFloating(name, props)`/`closeFloating(name)` in `shell/session`, `FloatingHost` mounted by `ShellLayout` outside the outlet, `@operai/ui` `FloatingPanel` on the window's edge clear of header/footer, dragged or moved with the arrow keys, position in memory); the shell owns the frame and a fallback ("Recording in progress · Open meeting") shown while loading and on any failure, the remote owns the content through the ADR 20261104-host-extension-federated-panel-through-the-shell loader (`meetings.recorderDock` → `meetings/RecorderDock`, plain-string props); the remote asks, the shell never loads a remote to find out; keeping the work alive stays the remote's job (the recorder counts holders, the panel hands the session to the widget and takes it back, the remote keeps the tab-close prompt); feature-detected both ways; amends specs/20261104-meetings AC-2.10 (no in-app prompt) and adds AC-2.12; rejected: a widget in the routed page or a portal from it, the shell rendering the recorder, loading the remote on every page, persisting the position (see docs/adr/20261110-shell-floating-slot-for-remote-widgets.md)
- [20261103] The project module is a seventh tool (`projects-api` :8086, DB `projects` + `projects-ui` :5181, shell route `/projects/$`) — a capability must be checked at the grain of what it protects (this record's entity, this field's owner), never just at the route, and a shared record must never be written from a stale picture; gating reads like writes is the same mistake as gating writes like reads: reads are open to every `projects:access` holder (both entities, ADR 20261101-crm-tool-shape-and-authorization posture); every write on a project or contract is entity-scoped `project:manage` (403 `out_of_scope`, NOT 404 — the caller can read the record; a refused write changes nothing) AND takes `If-Match` (ADR 20260807-optimistic-concurrency-version-if-match-cas-amends-0004; creates do not), including derived writes (transition, type change, team replacement, end date) and whatever principal runs them (specs/20261103-projects-handoff hand-off); the Bexio order id is a field owned by another role, so it has its own route and capability `contract:bexio` (`accounting`, unconditioned), accepted by no other route, and no other route reads it to decide anything; contracts are never deleted (DELETE 405 `not_deletable`, they end by an end date); no money anywhere in the module (D14); ids are text cuids; the seed adds the system role `project-manager`, gives `sales` access + entity-scoped manage and `accounting` access + bexio (no new administration role), `employee` nothing; `project:manage` joins `DIRECTORY_GATE_PERMISSIONS` (ADR 20261101-user-directory-gate-widened-to-deal-manage/0055, no other catalog may declare a `project:manage`) for the PM/team pickers while the list's PM filter reads `GET /project-managers` (access only); rejected: project tables inside crm-api, per-project visibility, a dedicated administration role, deleting a contract, a create-only capability for `sales` (see docs/adr/20261103-projects-tool-shape-and-authorization.md) *Amended 2026-12-23: removing a guest from a service desk takes no `If-Match`; the exception is only for a write that names one row, carries no value and answers 404 when the row is gone.*
- [20261103] A service that needs a narrow fact owned by another permission domain gets it over a narrow, purpose-scoped channel — never by forwarding the user's token (it fails for the users the feature is for), by widening the other domain's access, or by copying the data — and an unanswered question is handled per path, not once (a read degrades, a write that must confirm refuses), in either direction between two tools: projects-api reads CRM companies as `system:projects-api` with the scope `crm.companies.read` (`KNOWN_SERVICE_SCOPES`, ADR 20261006-scoped-service-jwt-fourth-notify-caller/0049 pattern) on crm-api `GET /system/companies` — its first `/system/*` route; `SERVICE_AUDIENCE` JWT only, a user JWT is never accepted, every credential failure is the same 401; returns `{id,name,entity,archived}` and nothing else (`q` non-archived, `ids` ≤ 100 archived included, `limit` default `ids.length` with ids); reads fail soft (`name: null`), a write that must confirm a company is 503 `crm_unavailable`, an unknown or archived company is 422 `company_not_found`; crm-api reading projects would need its own scope and its own route, and specs/20261103-projects-handoff's deals scope is a new scope, never a wider `crm.companies.read`; rejected: forwarding the user JWT, snapshotting company names, granting OPS `crm:access` (see docs/adr/20261103-projects-api-reads-crm-companies-with-scoped-service-credential.md)
- [20261110] A record's access is asked of the one service that owns its entity, as the caller, on every request, and never copied into a second store — activities-api holds the records and no permission catalog; each host answers `POST /activity-host/v1/resolve` with the forwarded JWT (2 s, batches of 25, never cached, fail closed → 503 `host_unavailable`, missing or unreadable → 404 identical to nonexistent), hosts are registry data; rejected: per-tool activity tables, crm-api as owner, an `activities` catalog in auth, hosts proxying activities-api; revisit when resolve p95 > 300 ms on CRM pages (add a `(sub, perm_epoch)` cache), a third host is added, or a host's access is per record. *Amended 2026-12-23: a principal with no Operai JWT (a guest or an application) reaches activities-api only through projects-api's system route, which decides who and is authorised by scope and `sub`; a ticket may have no author (see docs/adr/20261110-activities-service-access-delegated-to-host.md, amended by docs/adr/20261221-guest-and-webhook-ticket-writes-reach-activities-api-through-projects-api-as-a-system-caller.md)*
- [20261110] Caller-chosen ids replace cross-service transactions — a write that used to share a transaction becomes an idempotent call under an id the caller picks, compensated on failure; an erasure is ordered before the delete and fails closed, and a guard commits with the data it protects, never in another service (see docs/adr/20261110-caller-chosen-ids-replace-cross-service-transactions.md)
- [20261110] Records move between services by expand → copy → contract, and a copy is trusted only when a found-vs-present count proves every record arrived (never on exit code alone); a short announced write pause removes the dual-write and deploy-order gaps, and the source is dropped only in a later push, never with the switch (see docs/adr/20261110-activities-migration-write-pause.md)
- [20261111] Business content leaves our process for a third party's delivery network only in a form that party cannot read — push is standard Web Push with notify-api encrypting each payload (RFC 8291 aes128gcm, RFC 8292 VAPID, `web-push`); a plaintext-body API (FCM HTTP v1, any relay or email API) is not used for content, and any new intermediary call built from user or notification fields states what the intermediary can read, keep, and where the ciphertext and its metadata travel; rejected: FCM, content-free push with a service-worker fetch (needs a credential in the browser), hand-written RFC 8291 (kept as fallback) (see docs/adr/20261111-web-push-encrypted-payloads-not-fcm.md)
- [20261111] Whether a person sees a thing is decided by the party that can observe the state, never by a proxy for it (an open connection, a visibility flag reported earlier) — a push is suppressed or shown by the shell's service worker from the browser's own `visibilityState`, every device gets every push, and `tag` = notification id dedups per browser; rejected: skipping push while an SSE stream is open (a background tab swallows it), tabs reporting visibility to notify-api (racy, stale at the switch), always showing (double alert); Safari (endpoint `web.push.apple.com`) always shows, because it cancels the subscription after pushes that show nothing (confirmed by the specs/20261111-push-notifications spike) (see docs/adr/20261111-push-suppression-decided-by-the-browser.md)
- [20261112] A limit protecting one party's volume or failures is keyed by that party's verified identity and consulted only after its credential verifies — a shared network address, a claimed client id or a global constant charges one caller's traffic or mistakes to every other caller, and a refusal must never reveal credential validity; auth's `/system/*` routes verify first, count valid requests per calling service (300 tokens, 600 lookups per 10 min) and invalid ones per source address (20 per 10 min, one counter for both routes), with one byte-identical 429 and a fixed `Retry-After`; any new `/system` route inherits this (see docs/adr/20261112-system-endpoints-limited-per-verified-service.md)
- [20261112] A per-event check paid from a budget shared with other callers is spent by whoever raises the most events, and a memo of its answer must start its clock when the question is sent and keep only the granting answer — push's liveness check reuses a `found` answer for 30 s per user, counted from send, single flight, never `inactive` or `failed`; email notices stay a fresh lookup per send; before a new per-event caller joins a shared lookup, check its volume is caller-controlled (see docs/adr/20261112-push-liveness-answer-reused-30-seconds.md)
- [20261113] A setting that matters for correctness must live in exactly one place that is actually read — the Railway project (services, Postgres, volume, buckets, domains, build/deploy, replicas, EU region) is declared in `.railway/railway.ts` (Railway IaC, SDK `railway` pinned at the root), changed by a commit, previewed with `railway config plan` and applied by a person with `railway config apply`; variables stay unmanaged (no value or secret in the file); a destructive plan is a stop (in a single-file setup an omitted resource is deleted — never `--confirm-destructive` unread); `railway-drift.yml` plans on weekdays and fails on drift; the per-service `railway.json` (Config as Code, unread after 2026-12-01) were migrated by aligning the dashboard FIRST, then cutting over, then removing them; rejected: waiting for the cutoff, dashboard-only, managed variables, Terraform/Pulumi (see docs/adr/20261113-railway-infrastructure-as-code.md)
- [20261113] A document that names a resource by address makes every reader fetch what the author wrote, and a delete that removes the record before its stored bytes leaves bytes nobody can reach — a task's description is TipTap JSON (tasks only, ≤ 128 KiB, a plain `body` kept as paragraphs) whose images are nodes naming one of THIS task's stored files by id (else 422 `image_not_found`), rendered as React elements, never HTML; files live in activities-api's own EU bucket `activities` (presigned POST with type/size pinned, uploader confirms, 60 s presigned GET; images png/jpeg/gif/webp ≤ 10 MiB, attachments ≤ 20 MiB, 20 per task), access is the task's (read = see, edit = add/remove), the object is deleted before its row (task delete 503 on a bucket failure, FK RESTRICT), images dropped from the text are cleaned on the next save (no sweep), and forms keep chosen files in the browser until the task is saved; amends specs/20261110-activities AC-3.6 (see docs/adr/20261113-task-description-files-in-activities-api-bucket.md)
- [20261113] A way of organising shared records is the organiser's own — meeting folders are personal (`meeting_folder` per owner, `meeting_folder_entry` PK `(meetingId, userId)` so one folder per meeting and person, composite FK so an entry can only point at the same person's folder), one level, names unique per owner ignoring case, ≤ 200 per person; JWT-only `selfScoped` routes (`/folders`, `PUT /meetings/{id}/folder`), someone else's folder is a 404, `GET /meetings?folder=<id>|none`; deleting a folder leaves its meetings in no folder; never read by a model, a host or a log; rejected: creator-set or team-wide folders (a second access path to meetings, against ADR 20261104-meetings-tool-shape-visibility-by-participation), tags, nesting (see docs/adr/20261113-personal-meeting-folders.md)
- [20261104] Two tools that own different facts see each other's by asking the owner live over a scoped service credential — never by a copy or an event that must be kept right — and "could not find out" never shows as "nothing there", and "still free?" is decided by the store, not by a check: `crm.deals.read` (crm-api `GET /system/deals`: `stage=won` or `ids`, no amount/currency/owner/notes, won capped at 500 with `truncated`) and `projects.purchase-orders.read` (projects-api `GET /system/purchase-orders?dealIds=`: project + Bexio order id; amended 2026-11-05 from the 2026-11-04 `contracts` names, ADR 20261105-terms-and-purchase-order-two-optional-records-of-a-project-contract-retired) behind `system:<client>` service JWTs, a user JWT never accepted, one identical 401; the to-start queue and the "deal is no longer won" notice are computed at read time (no event, sync or backfill, D17); the queue and a take fail closed (503 `crm_unavailable`), a project/purchase order and the CRM deal page fail soft with unknown kept distinct from none (`deal.won: null` vs `false`, `deliveryKnown: false` vs `delivery: null`); crm-api reads projects-api through its OWN token provider, so `SERVICE_CLIENT_ID`/`SERVICE_CLIENT_SECRET` are a pair required with `NOTIFY_INTERNAL_URL` or `PROJECTS_INTERNAL_URL`; a take re-reads the deal's live stage and writes the project, its terms and its purchase order in one transaction — the unique `purchase_order.dealId` index, not the pre-check, arbitrates a race (409 `deal_taken`, nothing left behind); amended 2026-11-05: a third channel `crm.contacts.read` (crm-api `GET /system/contacts`, the PO's referent, personal data, ADR 20261105-handoff-take-and-purchase-order-receive-capabilities-auth-holders-listing-amends-0047) and no attach; rejected: syncing or eventing deals into projects-api, forwarding the user JWT, reusing notify's token provider (see docs/adr/20261104-projects-handoff-live-reads-between-crm-and-projects-over-service-credentials.md)
- [20261104] A figure has one author, and a value whose authority is elsewhere is never client input on ANY write path (create, update, import) — estimate-backed contract man-days are copied once from the estimate: a take sets them, `PATCH` keeps them, the client OMITS the member and sending it, even as `null`, is 422 `estimated_man_days_from_estimate` (omitted is never `null`); EstimAI 404 → `null` with `estimateId` kept, EstimAI unreachable or unconfigured → 503 and nothing written; estimai-api's first `/system/*` route, `GET /system/estimates/{id}/summary` (scope `estimai.estimates.read`, `SERVICE_AUDIENCE` JWT only, one identical 401), reads any estimate regardless of owner or collaborators — the one query not scoped to `sub` — so its answer is only `{ id, name, manDays }`, never content; `manDays` = Expected effort without AI gain, the unrounded sum rounded half up ONCE to one decimal, the formula a byte-identical copy of crm-api `src/offers/scope.ts` (`manDays` group in `scripts/check-shared-copies.ts`; change both in one commit); the router is mounted BEFORE the user-JWT estimates routers in `estimai-api/src/index.ts` (mounted after, it meets their wildcard `jwtMiddleware` and a service credential gets 401); rejected: forwarding the user JWT, a snapshot in crm-api when an estimate is marked ready, the latest offer's figure (see docs/adr/20261104-estimai-api-first-system-route-estimate-man-days-for-a-service-credential.md)
- [20261105] A project has two OPTIONAL records, never one record with a half-null side: `project_terms` (0..1, `projectId` UNIQUE — the old `contract` table minus its deal/company/origin/Bexio columns, every 021 terms CHECK kept as `terms_*`, `terms_not_internal`) for ANY project that has terms, and `purchase_order` (0..1, `projectId` UNIQUE, `dealId` UNIQUE NOT NULL, `estimateId`, `bexioOrderId`, `referentContactId`, `opsManagerId` NOT NULL) only for what a won deal brings; a PO is born only from the take (project + terms + PO in ONE transaction) — no route attaches, adds a PO to an existing project or changes a type, so "a hand-made project never has a PO" is "no route creates one" (PO routes `404 purchase_order_not_found`), and a PO is never deleted; a hand-made project may carry terms (`POST`/`PATCH`/`DELETE /projects/{id}/terms`; `409 terms_exist`/`terms_required`/`terms_not_allowed`), the nested 021 wire shape `{ startDate, endDate?, terms: <per-type> }` is kept, `projectManagerId` is nullable only while a PO exists, and the company CHECK is `("companyId" IS NULL) = ("type" = 'internal')` (`saas` is a client type); "contract" is retired in every checked identifier (`contract:bexio` → `purchase-order:bexio`, the contracts service scope → `projects.purchase-orders.read`, the old one refused at startup, `/system/contracts` → `/system/purchase-orders`); the migration is STACKED on PR #7 — 021's `20261103163000_init` kept byte-for-byte, one new `20261105120000_purchase_order` that opens with a guard REFUSING to run if `contract` has any row or any `saas` project exists (refuse instead of convert: data the new model cannot represent unambiguously is handled by hand); rejected: terms as columns of `project`, one `purchase_order` table with nullable deal columns (the hand-entered contract again), keeping the word "contract", converting data in the migration, rewriting 021's init (see docs/adr/20261105-terms-and-purchase-order-two-optional-records-of-a-project-contract-retired.md)
- [20261105] A permission about people is decided at the grain of what it protects and never by a copy: `handoff:take` (sales own entity, admin unconditioned: the queue and the take, with `project:manage` for the deal's entity — `403 forbidden` without any, `403 out_of_scope` for another entity) and `purchase-order:receive` (the new `ops-manager` role own entity, admin unconditioned: be a PO's ops-manager); auth `GET /authz/users/holders?resource=purchase-order&action=receive&entity=` (forwarded caller JWT, gate `HOLDERS_GATE_PERMISSIONS = [handoff:take]` — NOT the directory gate —, own limiter counting 403s, `no-store`, strict query, the pair pinned server-side so any other is `400 unsupported_permission`) answers `{ users: [{ id, name, unconditioned }] }` — no email, no entity — for active users who hold the pair for that entity (mirroring `scopeFor`, fail closed) and `projects:access`; **amends ADR 20261006-user-directory-endpoint-capability-gated** for this endpoint only by allowing the `unconditioned` bit (the directory's four fields, gate and "no role or other attribute" rule are unchanged; a further field is a change to ADR 20261105-handoff-take-and-purchase-order-receive-capabilities-auth-holders-listing-amends-0047); the admin override `oversees` = `scopeFor(permissions, "purchase-order", "receive", entity).length === ENTITIES.length`, NEVER `hasCapability` (it ignores conditions); the project manager of an awaiting project is picked only by the PO's `opsManagerId` read from the row who STILL holds `receive` for the entity, or by an `oversees` admin (`403 not_ops_manager`), check and write under the `If-Match` CAS, `planned` → `active` refused while awaiting; the ops-manager is chosen from auth live at the form and re-validated at the take (`422 ops_manager_invalid`, auth down `503 identity_unavailable`, fail closed, no cache); security rules (T18): the referent is an id on the PO, its name/job title/email/phone read LIVE from crm-api `GET /system/contacts` (`crm.contacts.read`, projects-api only; per-mode minimal shapes via explicit `select`, `ids` ≤ 20) once per project read and only when set, NEVER stored or cached, `Cache-Control: no-store` on every referent/contact answer, the same predicate at read and set (exact id + the project's/deal's company; one identical `422 referent_invalid` body), company derived by the server never sent by the client, no contact data in `/system/purchase-orders`, notifications, logs, error bodies or OpenAPI examples, one structured log line per take/referent change/pick, UI memory-only with text rendering and fixed-scheme `mailto:`/`tel:`; rejected: role-name filters on the directory, the directory gate, a reassign-PO flow, `hasCapability` for the override, copying or caching the referent, granting OPS `crm:access`. *Amended 2026-12-23, point 7: a third contact route for a desk (`project:manage`), and one copy of a chosen CRM contact's name and address into a desk entry, which a later change or erasure of that contact in the CRM does not reach (see docs/adr/20261105-handoff-take-and-purchase-order-receive-capabilities-auth-holders-listing-amends-0047.md)*
- [20261114] The design system is compiled once, by the shell, and shared with every remote as a Module Federation singleton — **amends ADR 20261031-shared-ui-library-consumed-as-source** (point 2 and its rejected option D): the shell shares `@operai/ui` `{ singleton, requiredVersion: false }`, every remote declares it `import: false` (no fallback, never bundled); each app resolves it through a `link:../operai-ui` devDependency because the plugin reads named exports from the installed package and a Vite alias bypasses sharing; `dedupe` keeps one React; the rich-text entry stays compiled by its three remotes (TipTap is not in the shell); deploy rule: a remote runs on the LIVE shell's library, so an export is added before a remote uses it and removed only after none does; a remote's standalone dev page no longer renders the library; rejected: per-app copies, a share with fallback, a `shell/ui` expose, sharing rich-text now (see docs/adr/20261114-operai-ui-shared-singleton-provided-by-the-shell.md)
- [20261115] Two implementations of one rule drift apart while each stays internally consistent, and a value a person typed becomes structure once it reaches a parser — any text an author writes (offer templates, `compute:` expressions, `source:` bindings) is read by the one pure engine `crm-api/src/offers/engine/` and its byte-identical copy in `crm-ui/src/lib/offerEngine/` with shared vectors, never a second parser, formatter or markup string built from an answer; a preview is drawn from the same resolved structure as the PDF; amended 2026-11-15: a CRM-supplied value (issuer legal name, issuer address) that is blank prints nothing and is never a missing field, a profile value is escaped exactly as an answer, and `systemRead` reports which system values the printed text read (see docs/adr/20261115-offer-template-self-describing-text-shared-interpreter.md)
- [20261115] A commit must be the version the person reviewed, and every delete of a working copy must name the version it consumed — generate, send and approve take no body: they read the stored draft pinned by `If-Match` and the template version, delete it with `WHERE version = $consumed` in the same transaction, and remove any object written inside that transaction when any later statement fails (see docs/adr/20261115-offer-draft-server-held-generated-from-stored-state.md)
- [20261115] A group that must keep exactly one current member is changed in one transaction, never by two writes, and an act that retires a member a person owns is the same act whether a person or a seed performs it — every route that makes an offer template current (create, duplicate, restore, language change, seed) runs the supersession function under the entity's advisory lock, and a legacy restore or the last active template of an (entity, language) is refused (see docs/adr/20261115-offer-template-format-supersession-per-entity-language.md)
- [20261115] A figure printed under a label is summed over the scope its label names, with one inclusion rule everywhere it is summed — a cost table prints a total per span of lines and never counts an option line, while the stored price stays the one-off figure, so a printed first-year total and a stored price can differ; a percentage discount must name its base (see docs/adr/20261115-offer-cost-table-total-rows-and-option-lines.md)
- [20261115] Uploaded bytes handed to a third-party parser become that parser's code paths — a browser renderer of a user file gets no worker, wasm, eval, font or map loads, no bearer credential (our code fetches the link and passes bytes only) and no CSP change, is exact-pinned and re-proven on every bump; a preview renderer of a file the PDF also reads is a second reader to check against the printing one — amended 2026-11-15 (OA-3, M-4): the letterhead is one render drawn on every page, and a main-thread parse is admissible only behind the server's decoded-size bound (`boundPdf`, checked and stored before any draw), with pdf.js `maxImageSize` as the second guard (see docs/adr/20261115-letterhead-preview-pdfjs-main-thread-in-the-remote.md, Amendment 2026-11-15)
- [20261115] A default that rewrites a copy it once wrote decides from the copy's content, once, under the lock and a version guard — a seeded row is replaced only while its SHA-256 equals a recorded shipped revision, otherwise marked kept and never revisited; an edit that differs only in spacing is still an edit, and no new default may insert a row beside a person's or rewrite text on every read (see docs/adr/20261115-seeded-content-upgraded-in-place-only-when-unedited.md)
- [20261115] Bytes a person supplied are sized by what a parser would decode, never by what the file says about itself — a length, a dimension or an object count the file writes is a claim, not a bound: any parser or renderer of a user PDF (crm-api, the browser, a deal annex, any future reader) runs only after `boundPdf` (decoded size, objects, streams, image pixels; `/Length` never read; JBIG2, Crypt and unknown filters refused) and stores only the checked bytes under a key nobody can still write (see docs/adr/20261115-uploaded-pdf-decoded-size-bound-before-parse.md)
- [20261115] A page break in an HTML rendering is layout, never content — one continuous text flow with empty floats for the gaps and a decorative, `aria-hidden`, `inert` page layer behind it: no page element, clipped copy, hidden measuring copy or multicol, and nothing in the flow establishes a block formatting context or paints a border except tables, their cells and a hand-edited section's clipped rule; any new flow element is checked against the in-page measurement (see docs/adr/20261115-paginated-preview-one-flow-float-rail.md)
- [20261112] Time entries get their own service and an ungated catalog with one oversight permission — `hours-api` (port 8090, DB `hours`) owns entries, categories and work types; the `hours` catalog has no `access` resource and carries `time-entry:read-all` (resolved live only on the oversight path, ADR 20261108-estimai-oversight-permission-amends-0036 shape) and `time-list:manage`, both admin-only and unconditioned; a holder of a read privilege never gains a write, and a record with a single writer takes no version precondition (see docs/adr/20261112-hours-api-time-entries-own-service-hours-catalog.md)
- [20261112] Time bookability is asked of the owner, as the caller, at write time — never decided from a copy of who is involved or with a service's authority: hours-api asks projects-api (`assignees`), crm-api (resolve `entityType: "deal"` → `involved`), activities-api (`GET /activities?dealId=` / `?ids=`) and meetings-api (`GET /meetings?ids=`) live with the forwarded JWT and fails closed, and reads a meeting's current deal from meetings-api's content-free `GET /system/meetings/hosts` (scope `meetings.hosts.read`, sub `system:hours-api`); a fact read with that credential (a meeting's deal) reaches a viewer only with the right to name it, id and name or neither, for every viewer including the author, and totals merge what cannot be named into `hidden` / `unavailable` / `deal-unknown` groups; a `dealId`-filtered read is refused 503 while meetings-api cannot say which meetings are linked, never answered low (the failure shape: a fact held under one service's right shown under another person's right, or a total that looks complete while it is not; see docs/adr/20261112-time-bookability-asked-of-owners-meeting-hosts-system-route.md, amendment 2026-11-12) *Amended 2026-11-26: a meeting linked to a project counts for that project as a linked deal does, its link read live from `GET /system/meetings/hosts?projectId=` (same scope and answer), refused 503 while meetings-api cannot say, with a `project-unknown` group (specs/20261112-project-hours).*
- [20261112] A screen every signed-in user must reach is ungated and absent from `TOOLS`, mounted on a shell-owned route with no `beforeLoad` — the hours screens are a new remote `hours-ui` at `/hours/$`, whose self-service calls never check a catalog permission while the oversight view stays behind its own; the admin lists are its Settings tab for `time-list:manage` holders (amended 2026-11-16: moved from admin-ui, as Refund's settings moved to refund-ui) (see docs/adr/20261112-hours-ui-ungated-remote.md)
- [20261116] A stack exception granted for one capability must not become the template for the next, and a service in another language gets none of the controls that a `package.json` used to trigger — `letterhead-api` is Rust with Typst 0.15.1 embedded for document layout ONLY (amends 20260703's "one backend stack"); every other backend stays Bun/Hono/TypeScript, a second Rust service needs its own ADR, and the missing triggers are attached by hand: mise `rust` pin, slim non-root Docker image, Changesets via a `package.json` shim + CHANGELOG, env-doctor entries, compose/Railway (`europe-west4`, DB `letterhead`, EU bucket) (see docs/adr/20261116-letterhead-api-is-a-rust-service-with-typst-embedded-for-document-layout-only.md)
- [20261116] A computation that cannot be stopped from inside must not run where other callers' availability, memory or secrets live, and a limit must be in the unit that runs out — Typst cannot be cancelled, so every render runs in a pre-started worker process (cleared environment, no secret, no network) that the supervisor SIGKILLs at 30 s or at the RSS cap; concurrency is set by worst-request memory (~855 MiB), `LH_WORKERS=2`, `LH_QUEUE=4`, 2 per caller, else 429 `busy`; the comemo cache is evicted after each render; image sizes are bounded from the header before decode (see docs/adr/20261116-renders-run-in-killable-worker-processes-and-concurrency-is-bounded-by-memory.md)
- [20261116] A stored record that promises to reproduce must name the code that produces it, and a guard nobody runs is not a guard — each letterhead version stores a `layout_version` (template + Typst version + fonts pinned by SHA-256), a render always uses the version's own layout (read as well as write; unknown layout refuses), old layouts stay compiled in (newer Typst as a renamed Cargo dependency), and a per-layout golden corpus runs in `.github/workflows/letterhead-api.yml`, a deliberate exception to "no CI runs service tests"; never edit an existing layout to fix a drift *Amended 2026-12-04: an element new to the content model may join layout 1 when the whole golden corpus stays byte-identical (only `layout.lock` re-recorded); first case `Paragraph.checkbox`, the box of a CRM option line.* (see docs/adr/20261116-a-letterhead-version-pins-its-layout-and-old-layouts-stay-compiled-in.md)
- [20261116] A preview must be made by the same engine as the thing it previews, and a restricted service is reached through the party that holds its credential — the letterhead preview is the PDF's own compile rasterised to 64-colour PNG pages (1.5 px/pt, ~65 KiB a page) plus page text, never SVG/HTML (browser fonts break AC-1.3); crm-ui calls crm-api `POST /deals/{id}/offer-draft/preview` (unsaved draft body), which calls letterhead-api with a service token, never the browser; at the `LETTERHEAD_SERVICE_ENABLED` switch this supersedes 20261115-paginated-preview-one-flow-float-rail and 20261115-letterhead-preview-pdfjs-main-thread-in-the-remote (those files are deliberately not edited) (see docs/adr/20261116-the-preview-is-the-pdfs-own-compile-as-palette-png-pages-and-the-crm-wizard-reaches-it-through-crm-api.md)
- [20261116] A record promised permanent must be protected at the database, not by the absence of a route, and its references must be permanent too — `letterhead_version`, `letterhead_version_asset`, `letterhead_change` and any referenced `letterhead_asset` have `BEFORE UPDATE OR DELETE` triggers that raise (Tier 1, as refund), FKs are `ON DELETE RESTRICT`, actor columns carry no FK (an FK `SET NULL` is an UPDATE), restore creates a new version, only unreferenced uploads older than 24 h are swept; any new history or version-dependent table gets the same triggers and a real-Postgres UPDATE/DELETE refusal test (see docs/adr/20261116-letterhead-versions-assets-and-change-record-are-immutable-in-the-database.md)
- [20261116] A view may sum its own figures in the browser only over one complete, all-or-nothing read of a bounded span — the Week view of My hours folds one week from the export's full walk, so every cell, row, day and week agrees, and a failed page is an error, never a partial grid; sums over loaded pages, a second server grid or a totals `groupBy=day` beside browser cells are rejected, and the time-tracking "no figure computed in the browser" convention narrows for that view only; amended 2026-11-19: the table view of My hours, week or month, folds a calendar month from the same complete walk (see docs/adr/20261116-week-view-sums-a-complete-read-in-the-browser.md)
- [20261116] A host embeds another tool's write as that tool's widget through the shell seam — plain strings in, nothing back; the host decides only whether to show the offer, never whether the person is allowed, because an affordance copied from the owner's rule stands in for asking the owner (hours-api decides each save as the caller; no copy of the dialog, no prefilled link, no callback) (see docs/adr/20261116-record-hours-widget-through-the-host-extension-seam.md) *Amended 2026-11-26: a widget may announce a content-free fact about its save (`operai:time-entry-recorded`, target only); a listener re-reads from the owner, never from the announcement (specs/20261112-project-hours D84).*
- [20261117] Context a person attaches is kept as long as the raw material it explains, and reaches a model unparsed — meeting attachments (files and links, specs/20261104-meetings US-15, A14) live in the meetings bucket under `meetings/<id>/attachments/<uuid>` (presigned POST pinned to an allowlisted type and the exact size, ≤ 20 MiB, 10 files + 10 links per meeting, confirmed by HEAD) and are deleted by the bucket's 29-day rule like the audio (`expired` derived on read); deleting the recording keeps them (`Storage.deleteAudio`), deleting the meeting removes them; editors are the agenda's (`assertMeetingEditor`, host reader 403 `attachment_editors_only`), readers everyone who can open the meeting, downloads a 60 s GET forcing `attachment`; a link is `http(s)` without credentials and NEVER fetched, only its label reaches a model; the fourth byte reader is bounded (PDF/PNG/JPEG/WebP/text only, ≤ 5 MiB each, ≤ 8 MiB total, oldest first, one `aiContextOf` for page and models, signature check only) and forwards bytes UNPARSED to Gemini (transcription) and Claude (summaries, Q&A) on Vertex `eu` — no parser in our process, Office files stored but never read; attachments are quoted data, never instructions, never cited, never evidence; best effort, and a refused request is retried once without them; amends ADR 20261104-audio-retention-bucket-lifecycle-verified-at-startup ("audio only") and ADR 20261104-meetings-api-reads-audio-bytes-third-reader; rejected: a dedicated non-expiring bucket, fetching links, parsing in process, Office to the AI, bytea in Postgres (see docs/adr/20261117-meeting-attachments-in-the-audio-bucket-forwarded-unparsed.md)
- [20261118] Something the system must do on a schedule runs in the service that owns the record, claimed before it acts — inventory-api reminds an employee to confirm a pending assignment 24 h after the offer, then every 7 days until answered (specs/20261006-hardware-inventory US-15): an in-process 15-minute tick (`startReminderScheduler`, off in tests and with `ASSIGNMENT_REMINDERS=off`), the due rule derived from `lastReminderAt` (pure `reminderClock.ts`, shared with the asset view), each reminder claimed by a CAS on `lastReminderAt` before the push and given back when notify-api does not take it or the history write fails; the push is a notify-api email notice (`email: true`), so inventory-api's service client holds `emails.send` too (grant it in `auth` `SERVICE_CLIENTS` before deploying); `POST /assignments/{id}/remind` forces one (`asset:manage`, 409 `reminder_too_soon` within the hour, 502 `reminder_not_sent`); a reminder is an action, not derived state, so ADR 20260714-invitation-lifecycle-derived-expiry-state still holds; rejected: a Railway cron service, jobs queued at offer time, send-without-claim, notify-api scheduling (see docs/adr/20261118-assignment-reminders-in-process-scheduler-claimed-by-cas.md)
- [20261117] A record people rely on to prove what was true must be protected at the database, and its history must not be rebuilt from a weaker record; and two resources must not get names a reader can swap — the legal-entity registry is `legal_entity_version` in auth, append-only (current = highest, no mutable row, a restore inserts n+1), `BEFORE UPDATE OR DELETE` and `BEFORE TRUNCATE` triggers raise (the first Tier 1 table in auth; `audit_log` stays Tier 2), actor columns carry no FK (an FK `SET NULL` is an UPDATE), tests run in a rolled-back transaction, never by deleting rows; read by any signed-in person and by services through `legal-entities:read` (one serializer, two routes); a scope for a suite resource hosted by auth has no service prefix and uses the colon form, in the resource's own word (never `companies:read` beside `crm.companies.read`) (see docs/adr/20261117-legal-entity-registry-in-auth-is-append-only-versions-immutable-in-the-database.md)
- [20261117] A document must print one version of a shared fact, chosen by the party that owns it and never by the caller, and an old peer must refuse what it cannot honour rather than print without it — letterhead-api reads the issuer's details from the registry (`contentVersion: 2`, `entityData` accepted and discarded in v1 and v2, so a skewed deploy fails closed), v2 carries `legalEntityVersion` (409 `legal_entity_version_mismatch` → drop cache, rebuild, retry once); every consumer keeps one cache entry per process, age counted from when the request was SENT, fresh 30 s, usable 60 s only when the refresh fails, then 503 `legal_entities_unavailable` and no document (a preview may degrade, a document may not); any new tool printing the issuer inherits this (see docs/adr/20261117-the-letterhead-service-reads-the-issuers-details-itself-and-consumers-use-them-for-at-most-60-seconds.md)
- [20261117] A permission must not be granted for a page its holder cannot reach, and reaching an area must not open the area's other rooms — `/authz/me` derives `admin` into `apps` for a holder of `legal-entity:manage` over at least one entity (`adminAreaReachable`, built on the coverage function the management routes use; `/authz/resolve`, `/authz/app-access-check` and the directory keep their derivation), admin-ui shows each section by its own capability (hidden URLs redirect), the admin APIs keep `requireAdmin`; `apps ∋ admin` is a menu entry, never proof of administrator rights *Amended 2026-11-19: derivation is a `DERIVED_APPS` table, `admin` from `legal-entity:manage` and `accounting` from `accounting:read` or `manage` covering at least one entity (no `accounting:access` action); a link that depends on one entity (Refund's AC-7.3) is decided by the service from resolved permissions, never from `apps`.* (see docs/adr/20261117-an-app-is-reachable-through-a-capability-it-administers-admin-in-authz-me-apps-and-admin-ui-sections-by-capability.md)
- [20261117] A move is not done while its source can still change and its destination applies stricter rules — the CRM's legal details move to the registry by expand → copy (operator-run dry-run-by-default script in auth, read-only CRM session, credentials in the environment only; never overwrites, a difference is reported `mismatched`) under an announced settings freeze → pre-switch dry run (present 2, mismatched 0) → switch (order-independent) → contract in a later push; version 1 is `action: import`, creator null (the system), values the new rules refuse move as they are and are reported; a tolerated old-client write (legacy keys) is a silent drop, removed at the contract; a new ADR applying 20261110's pattern, not an amendment of it (see docs/adr/20261117-the-crms-legal-details-move-to-the-registry-by-expand-copy-switch-contract-and-version-1-is-attributed-to-the-system.md)
- [20261117] A control that exists to fire after something went wrong must not hang off its trigger by a path that can be lost silently (a restart, a timeout or an outage between commit and send), and must not make the downstream's trouble block the action — a notice of a protected legal-entity change (legal name, VAT, IBAN) is a durable duty: `legal_entity_notice` rows written in the version's own transaction (recipients fixed then, no value in any row, log, key or audit entry), sent by auth's dispatcher (kick after commit + 15 s sweep on every replica, `FOR UPDATE SKIP LOCKED`, 60 s lease, +1/+3/+5/+10/+20 min then 30 min, given up 24 h after the version), every first failure, late success and give-up in the audit log, retries safe by receiver idempotency; amends 20261105 (auth's second kind of notice, same `admin` origin and scopes) and departs from 20260716 §4 (best effort) for this notice only; any new durable send needs the same pair (row with the fact + a receiver that recognises repeats), or a stated reason why best effort is enough (see docs/adr/20261117-notices-of-a-protected-legal-entity-change-are-a-durable-duty-an-outbox-written-in-the-versions-transaction-sent-at-least-once-for-24-hours-with-outcomes-in-the-audit-log.md)
- [20261117] A retried call must not repeat its effect, and a capability must not let every holder do everything it can express — notify-api `/system/notifications` and `/system/emails` take an `idempotencyKey` scoped to the verified calling `sub` (partial unique index on notifications; on emails unique only over `sent` so failed attempts can be retried; a repeat answers 200 before any address lookup; the key reaches Resend as `<sub>:<key>`), and `EMAIL_TEMPLATE_POLICY` binds a template to its callers (403 `template_not_allowed`) and decides who may address by `recipientId` (`legal_entity_change`: `system:auth` only, `data` a strict closed shape, nothing beyond an IBAN's last 4 characters, no free text); a new retried route needs a key, a new template needs a stated caller list and a closed `data`, never caller-written text; amends 20260714 and 20261101; *Amended 2026-12-23, points 5 and 7: a text one bound caller writes that reaches an identity field a third party reads (the `From` line, `Reply-To`, any header a provider parses) can carry a second address, so a template bound to one caller may set only the sender's name, from one bounded member of its closed `data`, never the address; the route takes that member, no caller sends a name, and a sender name open to every caller is refused* (see docs/adr/20261117-notify-api-system-routes-protect-against-repeats-by-a-caller-scoped-idempotency-key-and-bind-a-template-to-its-caller-with-closed-typed-data.md)
- [20261117] A decision that depends on a server rule must ask the server, not keep a copy that can drift, and a prompt only well-behaved clients see is a convenience, not a control — admin-ui confirms a protected legal-entity change (legal name, VAT, IBAN) by asking `POST /legal-entities/{entity}/versions/check` (the save's own body, rules, authorisation and refusal order; read-only, own limiter, no echo); a refusal of the check is a refusal of the save (no dialog), a check that cannot be made saves nothing, Confirm sends the very body that was checked, every Save checks again; the registry does NOT enforce the confirmation (owner-accepted non-goal, a direct caller is covered by the notice only), so never describe it as enforcement; any dry run must refuse in the save's order and never become an oracle (see docs/adr/20261117-a-confirmation-is-backed-by-a-read-only-server-check-it-is-admin-uis-and-the-registry-does-not-enforce-it-and-when-the-check-cannot-be-made-nothing-is-saved.md)
- [20261117] A mode that exists for one output (the configurator preview) must not alter or leak into the real one, and a patch of a pinned artefact must fail loudly when its anchor is missing — letterhead layouts draw the "missing" mark by an in-memory replacement of one template line (`MARKING_FROM`, exactly once, in `engine/src/layout/mod.rs`; layout 1's `main.typ` is never edited, golden corpus byte-identical), the drawing holds the bare label in ink `3a2a00` over `ffe58a` (no bundled font has `⟦ ⟧`), the page text adds `⟦Label⟧` (a wrapped label keeps both brackets), only the preview job may set `mark_missing`; a layout 2 must provide the mark with the same data (`t`, `m`) and ink and the same tests, else the preview is refused with `Internal "mark missing"`, never drawn unmarked; a new cue needs a text alternative in the layer that can carry it, and a third language or placeholder extends the closed label list, drawing, matcher and tests together (see docs/adr/20261117-a-layout-draws-the-configurators-missing-mark-through-a-runtime-patch-of-one-template-line-the-label-only-in-the-drawing-and-the-brackets-only-in-the-page-text-and-a-layout-that-cannot-is-refused.md)
- [20261118] A control with native browser meaning must not be placed where a surrounding element gives it another, and jsdom will not tell you — `@operai/ui` `ConfirmDialog` and `FormDialog` render their own `<form>` and `Dialog` does not portal, so mount them as a sibling of the page's form (or in a slot outside any form), never inside it (nested forms: Confirm submits the outer form natively, no POST; defect D3); assert `document.querySelectorAll('form form')` is empty in every dialog state and prove the confirming control in a real-browser journey, keyboard included; the same shape applies to any library component that renders a native element with behaviour (button in link, form in form), also after a library change adds one (see docs/adr/20261118-a-dialog-that-renders-its-own-form-is-mounted-beside-the-form-never-inside-it.md)
- [20261118] A value chosen by the caller must not make a service spend a shared, bounded resource of a third party, and spacing is not a budget — letterhead-api re-reads the registry for a `legalEntityVersion` pin only when the pin is NEWER than the version held (an older or equal pin cannot be cured by a read: 409 `legal_entity_version_mismatch` at once, no call), at most once per second and at most 30 times in any 10 minutes per process (100 under T76, lowered by T77; a pin-forced refresh keeps the held entry as fallback) (`refresh_for_pin`; auth allows 300 per service per 10 minutes shared by all replicas), anything beyond answers the 409 at once; crm-api waits 1 100 ms before its single retry (past the one-second window); the same applies to any request-forced refresh (no-cache header, refresh parameter, retry loop): bound it by spacing AND count below the upstream allowance, per replica; amends 20261117 letterhead-service ADR points 3 and 4 (see docs/adr/20261118-a-pin-ahead-of-the-held-version-forces-one-registry-refresh-at-most-once-a-second-and-100-times-in-10-minutes-per-process-and-any-other-mismatching-pin-is-answered-409-at-once.md)
- [20261118] A record that tells others who did something must not take the "who" from a field its subject can edit, nor look it up after the event, and an exception to "carries no value" is a closed list — a notice of a protected legal-entity change names its author by the account email read from the `user` row inside the version's own transaction (`legal_entity_notice.authorEmail`, Tier 2, every row of the version, never updated, never on `legal_entity_version`, no display name anywhere in a notice; an address failing `noticeAuthorEmail` or `null` reads "no email address on record"); it is the one personal value a notice carries, only in the body, push text, email, stored notification and the column — never in a log, audit entry, key or 400 body (sentinel tests both ways); recipients are still addressed by `recipientId` and history/audit keep the name (OQ-16); amends 20261117 notices (point 3, N1, GDPR) and notify-api (point 7, GDPR); any new surface that names an author, or a second personal value, needs its own decision (see docs/adr/20261118-a-notice-identifies-its-author-by-the-account-email-captured-in-the-versions-transaction-and-that-address-is-the-one-personal-value-a-notice-carries.md)
- [20261124] A won public tender becomes a project without a purchase order — same queue and take route; for a tender (`kind: tender` from crm-api `GET /system/deals`) the body carries `projectManagerId` (required, checked live) and no `opsManagerId`/`referentContactId` (422 `not_for_tenders`; a deal refuses `projectManagerId`, 422 `only_for_tenders`); project + terms in one statement, the funding body as company, NO purchase order; linked by `project.tenderDealId` UNIQUE (the database arbitrates two takes, 409 `deal_taken`), CHECK `project_tender_shape`; `/system/purchase-orders` answers it with `purchaseOrderId: null`; amends 20261105 terms/PO and 0047; rejected: a PO without an order, a separate route, a "funded" type (see docs/adr/20261124-a-won-public-tender-becomes-a-project-without-a-purchase-order-linked-by-the-tender-deal-and-its-project-manager-chosen-at-the-take.md)
- [20261120] An activity's details visibility is the author's choice, stored on the record by activities-api — `activity.detailsVisibility` (`everyone` default | `sales_team` | `author`), CRM only (CHECK + registry `restrictsDetails`, Projects 422 `field_not_allowed`), set and changed by the author only; the sales team is a fact crm-api's resolve answers live as `salesTeam` (`dealScope(c).length > 0`, never `hasCapability`), absent = not in the team (fail closed); a caller who may not see the details gets the activity with `body`/`task.description` null, `task.files` empty and `detailsHidden: true`, a file URL is the missing-file 404; the author and a task's assignee always see them, no role overrides it; crm-ui deploys after activities-api (strict create schema); amends ADR 20261110-activities-service-access-delegated-to-host (see docs/adr/20261120-activity-details-visibility-stored-by-activities-api-sales-team-answered-by-the-host.md)
- [20261118] A figure other numbers are computed from must not change, or be believed, without anyone having decided it, and an outside party's failure must not become ours — refund-api's monthly CHF rates (BAZG, `src/fx/`) are fetched ON DEMAND (admin "Fetch now", Settings `fetchDue`, an export that finds a rate missing), never by a scheduler or cron (a tick is only for actions toward a person, 20261118 reminders); only completed months + 5 days (the source also answers for current and future months), `<monat>` echo must match, DOCTYPE/ENTITY refused, constant https host, `redirect: "error"`, 5 s, 512 KiB, 15-min throttle; a fetched (currency, month) is recorded ONCE (partial unique index, never overwritten, a later difference is logged in the attempt log only), an admin correction is an appended row and wins, a failed fetch is a logged attempt and a "missing rate" blocker, never a 5xx or a default of 0/1; any new external reference data follows the same rules *Amended 2026-11-19: the rates now live in accounting-api (`src/rates/`), per entity (WellD Italia: no source, fetch 422 `no_rate_source`); "admin" = `accounting:manage` covering the entity; the triggers are `manager` (Fetch now, the once-per-visit auto-fetch) and `consumer` (refund-api's rates read, 6 s total budget inside its 10 s deadline), derived by the server and never sent by the caller; a consumer copies the rate onto its line, so a correction no longer moves a copied line.* *Amended 2026-11-19, accounting sign-off: a source must not be believed (or labelled as an authority) because it works and matches one known value — verified 2026-11-19 that the AFC/ESTV's own "XML-File" for the monthly VAT average IS the BAZG endpoint already read, so the feed stays, the UI names the AFC/ESTV, the internal id `bazg` names the channel; the proof is repeatable (opt-in `ACCOUNTING_LIVE_RATES=1` live test, once per release, never CI); the 25th-to-24th window vs the 5-day grace rule and the SIX Financial Information licence note remain open owner items.* (see docs/adr/20261118-monthly-exchange-rates-are-fetched-on-demand-from-the-federal-source-recorded-once-and-corrected-only-by-an-admin-never-by-a-scheduler-and-the-outbound-fetch-is-hardened.md)
- [20261118] An identifier people quote must not be issued twice, consumed by work that did not happen, or changed after it was quoted — receipt numbers (`MC26/014`) come from a `receipt_counter` row per (employee, year of the expense date) locked `FOR UPDATE` inside the approval transaction (ascending year order; a Postgres SEQUENCE is out: gaps on rollback), are stored on the line at numbering time (initials never recomputed), and are immutable in the database (`refund_line_accounting_guard`: no change to the five receipt columns, no DELETE; counter only grows; unique index as backstop); numbering by expense date, then `createdAt`, then id; approvals answer 409 `accounting_release_pending` until `bun run accounting:release` has backfilled legacy WellD CH lines (offsets only where no number exists yet); any new numbered document allocates inside the transaction that uses the number and fences its backfill before live issuing *Amended 2026-11-19: `accounting:release` reads Accounting first and, if it cannot, exits 2 having written nothing (no offset, number, classification or marker); it no longer seeds the catalog (accounting-api `seed:welld-ch` runs first); approval reads Accounting BEFORE its transaction so the counter lock is never held across an HTTP call.* *Amended 2026-11-19, accounting sign-off: a sequence another party already advanced must not restart from zero because its starting input was optional, keyed on someone who does not exist yet, or applied once — the 2026 hand-issued last numbers are a REQUIRED release input (`accounting:release --offsets <csv>`; missing = writes nothing, exit 3; a header-only file says "none"), stored append-only in `receipt_number_baseline` by lower-cased email and applied when an employee's 2026 counter row is CREATED (so it reaches people not yet in Refund; year 2026 only, 2027 starts at 001); a doubtful register entry counts toward the maximum — a gap, never a repeat.* (see docs/adr/20261118-receipt-numbers-come-from-a-row-locked-per-employee-and-year-counter-inside-the-approval-transaction-and-are-immutable-in-the-database.md)
- [20261118] A fact settled at one moment must not stay a live reference, and a permission must be decided on the status that is locked, not the one that was read — accounting classification (ledger account + VAT code per WellD CH line) is resolved live by ONE pure function (`resolveClassification`, shared by view, approve, release backfill and export blockers; an inactive default account = none; VAT has no default) until approval, frozen on the line in the approval transaction (missing = 409 `classification_missing`, nothing changes), changed afterwards only with `request:reclassify` (approved, not paid; conditions `entity` + `self-approval`, seeded like `approve`; scope checked on the line's own entity; the owner is refused 403 `self_approval_forbidden` when either their `reclassify` or `approve` grant is self-restricted), refused when paid by the route, and by the database trigger once numbered (a line with no receipt number, a legacy line of a request paid before this feature, must stay classifiable for the release backfill, so the trigger leaves it alone; after the release every non-rejected line is numbered in the transaction that freezes its classification, so every later paid line is locked; plan IS-1); the PUT locks the request row and picks the permission from the locked status; withdraw clears overrides; account/VAT/CHF travel only on `GET /review/requests/{id}/accounting`, never on `GET /requests/{id}` (key-set test) *Amended 2026-11-19: a line holds COPIES by natural key (`accountNumber`/`accountName`, `vatCode`/`vatRateBasisPoints`), not ids; defaults and designation are append-only copy rows validated live; options and "active" come from Accounting (states active, deactivated, not_found, unverified); an Accounting outage refuses approval, classification and default changes with 503 `accounting_unavailable` and writes nothing; the guard also makes the rate copy write-once (null to set only).* *Amended 2026-11-19, accounting sign-off: a plausible value must not be filled in for a fact that varies per record and nobody decided, and a gate must not demand a value that may be legitimately empty — the VAT code has NO default of any kind (no type default, no foreign-currency designation; table, route and `vatCodeIsDefault` retired) and is optional: a hand copy or none, `vatCode: null` on the PUT clears it, approval/release/export blockers need the ACCOUNT only (`missing` is `["account"]`), `vatAmountCents` is null without a code (IP00 is a decided 0.00), 14 account-only type defaults; multi-rate receipts are split by the employee, one rate per line.* (see docs/adr/20261118-accounting-classification-is-live-until-approval-then-frozen-and-changing-it-afterwards-needs-request-reclassify-and-is-refused-by-the-database-once-paid.md)
- [20261118] A money figure that appears in several places must not be computed in each from rounded, stale or partial inputs, and a missing input must not become a plausible number — the CHF amount and the VAT amount of a refund line are DERIVED ON READ, never stored: `chfCents = round(cents x rateMicros / 1e6)`, `vatCents = round(chfCents x bp / (10000 + bp))` (VAT extracted from the ROUNDED CHF amount; net-from-gross is a different formula and needs its own vectors), BigInt, one half-up rounding per figure, golden vectors in `amounts-vectors.json`; no rate = `null` + `rateMissing` and an export blocker, never 0 or 1; a rate correction changes later exports (logged by hash); any future total is the sum of per-line rounded figures *Amended 2026-11-19: the inputs are the line's COPIED rate and copied VAT rate, not the rate in effect; a rate-pending approved line has no amount (null, never 0 or 1); a correction no longer changes a line that holds its copy.* (see docs/adr/20261118-chf-and-vat-amounts-are-derived-on-read-from-integer-micros-and-basis-points-rounded-once-half-up-and-never-stored.md)
- [20261118] Data that leaves the system must be provable afterwards and must not be read by the receiver as instructions — the WellD CH accounting export (an XLSX journal workbook since 2026-11-19; CSV originally) is generated on request and never stored; every download writes an append-only `refund_batch_export` row (actor, batch, row count, SHA-256, format version) BEFORE the body is returned (log failure = 500, no file; the summary writes none); blockers (missing rate, unclassified or unnumbered line) = 409, never a partial file; deterministic bytes (no timestamp, code-point sort); every text cell starting `= + - @ TAB CR` is prefixed with `'` (a future import must know it); the dialect lives only in `exportFormat.ts` (`FORMAT_VERSION`, provisional until accounting answers); scope must cover `welld_ch`, not only `request:review`; any new outbound report needs the same three answers: who may pull it, what proves what left, can a cell be read as a command *Amended 2026-11-19: the first successful export copies pending rates inside the export transaction (lock, write where null, audit `line_rate_copied`, build, log row, commit, then send; a refused export copies nothing); Accounting unreachable is its own 409 blocker `accountingUnavailable`, not a missing rate and not a 503; a batch whose lines all hold their copies never calls Accounting.* *Amended 2026-11-19, accounting sign-off: the file is an XLSX workbook in the accountant's template (`Date|Description|Debit|Credit|Amount|Currency|Tax|Note`, route `…/accounting-export/file`, `FORMAT_VERSION` 2, not CSV); a guard written for one carrier's syntax must not be carried to another (the CSV leading `'` is gone) and a hash is a fingerprint only if the bytes are deterministic, so `xlsx.ts` is a small in-repo writer (ZIP STORE, fixed entry order and 1980 dates, no docProps, no dependency), and text only ever reaches a cell as an XML-escaped shared string with `quotePrefix`, never a formula, control characters flattened to spaces; Debit is a number only when the account is in canonical decimal form, else text, never re-typed; an importer needing sheets, formulas or a Table object reopens the library choice.* (see docs/adr/20261118-the-accounting-export-is-generated-on-request-never-stored-and-logged-append-only-with-its-content-hash-and-format-version.md)
- [20261119] A decision about facts another party owns must not be made from a copy that drifted, a guess after a failed read, or a pointer that rewrites the past, on the write side as much as the read side — accounting-api owns ledger accounts, VAT codes and monthly rates; a consumer (refund-api first, then any module that books against a list) reads them LIVE as itself (`system:<service>`, scope `accounting.reference.read`, sub allowlist, one identical 401, GET only, never the user's token), keeps NO copy across requests (one snapshot per operation, one 10 s deadline, read outside any DB transaction), writes onto its own record, by natural key (number or code, never the owner's ids), a copy of exactly what it books when it books it (a rate not yet published stays visibly pending and is copied once, write-once at the database), validates every key it stores (the type-default accounts and hand-set line keys) against the live read too, and REFUSES when it cannot read (503 or a named blocker, never stale, never a default; "could not find out" is not "nothing there"); the wire schema is one shared-copy file (`accountingWire`); a cache is allowed only send-stamped, at most 60 s, never served after a failed refresh; editing a number or code, a consumer needing writes or a second consumer reopens it *Amended 2026-11-19, accounting sign-off: write-side live validation now covers account defaults and hand-set line keys only — VAT defaults and the foreign-currency designation are retired, a line's VAT code is optional and chosen by hand; every stored key keeps a live check on write, and a retired storage must leave no route that still accepts the key.* (see docs/adr/20261119-accounting-reference-data-belongs-to-accounting-api-which-consumers-read-live-with-no-copy-kept-across-requests-copy-by-natural-key-onto-what-they-book-and-refuse-to-act-when-they-cannot-read-it.md)
- [20261119] A change to history other copies of the history have already built on must not be made by rewriting it, and a move must not leave two sources that both look current — data that moves between services before its release moves by ONE additive migration in the source (add what stays, carry its own data touching only new columns, `CREATE OR REPLACE` guards BEFORE dropping the columns they name, CHECKs `NOT VALID` then `VALIDATE`, drop what moved; proved by a migration test on fixture data at the previous migration); a migration any database has applied is never edited, released or not, and what moved is re-entered in its new owner by an idempotent operator-run seed; a move with users needs expand, copy, switch, contract instead (see docs/adr/20261119-data-that-moves-from-one-service-to-another-before-the-release-moves-by-an-additive-migration-that-carries-what-the-source-keeps-and-drops-what-moved-and-an-applied-migration-is-never-edited.md)
- [20261119] A working provider must not be judged dead because its consumer gave up first, and the caller must not be able to say what the work was — on-demand outbound work a provider does for a consumer runs on a budget strictly inside the consumer's deadline (rates: 6 s inside refund-api's 10 s, with a cross-package test relating the two constants; every chain of calls: each inner deadline fits the outer minus a margin; a slow third party is answered `missing` with a reason, not an error), and any log or audit field saying why or by whom (the fetch attempt `trigger`, `manager` or `consumer`) is derived by the server from the verified principal, never read from the request body (see docs/adr/20261119-on-demand-outbound-work-that-a-provider-does-for-a-consumer-runs-on-a-budget-strictly-inside-the-deadline-of-the-consumer-and-what-triggered-it-is-derived-by-the-provider-never-claimed-by-the-caller.md)
- [20261124] An identifier people already quote must not get a second authority, and the one allowed exception to "never shared" must be data the database checks, not an exclusion from the rule — a receipt number is `issued` by the counter, or imported AS WRITTEN from the accountant's register (`paper`) or a confirmed split (`paper_split`): stored text trimmed + upper-cased and never re-padded, `receiptYear` = expense year, paper seq 0 allowed, only for 2026 lines and only for a number on a register row of the SAME employee; unique on (owner, year, seq, `receiptSplitPart`) plus a deferred trigger (one number, one date, all `paper_split`; an issued number is never shared); guard v3 freezes the new columns; the 2026 baseline = max(offsets, EVERY register row mapped to the employee, imported seqs) written as the existing baseline row, so any new importer must start the issuer after the highest value of all sources, doubtful and unmatched rows included (a gap, never a repeat); amends 20261118 receipt counter (see docs/adr/20261124-a-receipt-number-is-issued-by-the-counter-or-imported-as-written-from-the-accountants-register-and-the-counter-continues-after-the-highest-of-both-and-only-a-confirmed-split-receipt-may-share-one-number.md)
- [20261124] A label stamped into a permanent identifier must not be rewritten backwards, read twice in one operation, or decided by a check that a second writer can beat — an employee's receipt code (2-3 ASCII letters, validated before upper-casing so `ß` is refused) replaces the derived initials for NEW numbers only, read once per `classifyAndNumber` call inside the transaction, issued numbers and imported paper text never change; stored as `receipt_code` (mutable, unique `code`, decides the race) + append-only `receipt_code_change`; set/change/clear under a per-employee advisory lock; 409 "in use" names no holder; a shared prefix, with or without a code, is flagged in Settings (a code equal to a codeless colleague's initials is flagged on both rows) and refused only by the release (exit 9), never at approval; the 409 rule is unchanged (refused only when another employee holds the code or has a number with that prefix); capability `receipt-code:manage` seeded to `accounting` and `admin` only, NOT `refund-admin`, never `settings:manage`; any other per-person label needs the same set/clear/history/unique/own-capability answers (see docs/adr/20261124-a-receipt-code-per-employee-overrides-the-derived-initials-for-new-numbers-only-is-stored-as-a-unique-current-row-with-an-append-only-history-and-is-managed-by-its-own-capability.md)
- [20261124] A document from outside must not be interpreted beyond what we need, re-typed through a locale on the way in, or quoted back in an error — operator imports read the accountant's `.xlsx` directly with the in-house, dependency-free reader (`scripts/release/xlsxReader.ts`: ZIP stored + deflate only, ZIP64/encryption/over 10 000 entries/over 20 MiB/over 64 MiB inflated/CRC mismatch refused, `<!DOCTYPE` refused, five entities only, formula without cached value refused, totals rounded on the decimal string, four columns by header, only sheet row positions kept, exit 6 names the rule and never a cell); no CSV export (locale turns exact keys into doubts), no xlsx library, no second format; the reader is the mirror of the 20261118 writer, so a new input or output format needs the same refusals and a hostile-fixture test; constrains the Excel detail extract (see docs/adr/20261124-operator-data-imports-read-the-source-workbook-directly-with-an-in-house-dependency-free-xlsx-reader-that-refuses-what-it-does-not-understand-and-quotes-no-cell.md)
- [20261124] A person's decision must not be applied to inputs they never saw, assumed from silence, or previewed by other code than the run — a one-off release needing judgement runs as propose (`--dry-run --register --propose`, file written `O_EXCL` 0600 outside any worktree: a `--propose` path inside a git worktree is REFUSED, exit 1, nothing else read or written, while read-only paths only warn) → confirm (a person sets every `worker`, `line` and `row` record to `confirmed`; a pre-filled exact match still needs it) → check (`--pairing`, the REAL transaction rolled back) → run; the file carries the SHA-256 of the workbook and a digest of the line list, a change is exit 7 stale and decisions are never carried over; the report recomputes proposals instead of trusting the edited file and names people only as `<prefix> · <id8>` (`--show-emails` removed); exits 5 (input not given), 6 (unreadable), 7 (stale), 8 (not decided), 9 (shared prefix, no code), 3 retired and never reused; a completed marker is read FIRST and exits 0 with no read or write, whatever the flags (it precedes the worktree refusal); any later operator migration reuses these conventions (see docs/adr/20261124-a-one-off-release-that-needs-human-judgement-runs-as-propose-then-confirm-then-run-and-the-confirmation-is-a-file-bound-to-its-inputs-and-refused-when-they-changed.md)
- [20261124] A fact one service copies from another is pushed by its owner as a versioned state built at send time through an until-delivered outbox, and the receiver applies only a version not older than the one it holds — meetings-api bumps `Meeting.hoursSeq` and writes a content-free `hours_notice` in the transaction that changes a meeting's start, duration or Operai participants (or deletes it), its job runner reads the current facts when it sends them to hours-api `POST /system/meeting-hours/v1/notices` (scope `meeting-hours-notices.send`, `sub` `system:meetings-api`), hours-api applies under a per-meeting row lock and re-applies an equal version; never a snapshot queued earlier, a coalesced pending message, a read-back route or a timer pull feed; the release's existing records are backfilled by the owner's own migration, never by an operator script (see docs/adr/20261124-meeting-hours-facts-pushed-by-their-owner-as-a-versioned-state-built-at-send-time-through-an-until-delivered-outbox-and-applied-by-hours-api-only-when-not-older.md)
- [20261124] A time entry the system writes follows its source fact only while its person has not changed it, and is never written again once its person removed it — a second, automated writer of a person's own record must not undo or resurrect a choice it cannot see: `followsMeeting` cleared by any person PATCH, every system write guarded by `AND "followsMeeting"`, a `meeting_hours_block` written in the same transaction as the person's DELETE, one automatic entry per (user, meeting) by unique index; rejected value comparison for "untouched", a soft-delete tombstone in `time_entry`, recreation after delete, suggest-and-confirm (see docs/adr/20261124-a-system-written-time-entry-follows-its-source-fact-only-until-its-person-changes-it-and-is-never-written-again-after-the-person-removed-it.md)
- [20261124] A figure a client reports and the server can measure is checked against the measurement at the one commit that holds both, in both directions, before readers poll it — an unchecked claim, a one-sided check, a "could not measure" read as agreement, or a correction after the watched state ends each leave the wrong figure in front of readers; replace only beyond noise (larger of 30 s and 10 %), never always, never refuse the record (meeting duration: `prepare_audio`'s step-3 commit, `durationAfterMeasure`; see docs/adr/20261124-a-duration-a-client-reports-is-replaced-by-the-one-the-server-measures-when-they-differ-by-more-than-the-larger-of-30-seconds-and-10-percent.md)
- [20261126] A record's hours are read by whoever the record's owner says may read it, asked as the reader on every request, and the per-person part only by a role the owner states — never a service's own token, a copy of the role holders, or a client flag decides another person's data is shown: `GET /time-entries/summary` in hours-api, owner's resolve answer with `projectManagerId`/`ownerUserId`, withhold `byPerson` on auth outage; amends 20261112-hours-api-time-entries-own-service-hours-catalog (see docs/adr/20261126-a-record-hours-summary-is-authorised-by-the-records-owner-as-the-reader-and-its-per-person-part-by-a-role-the-owner-states.md)
- [20261126] A figure set against another owner's figure is composed on the screen that owns the comparison, from each owner's complete answer, and a panel about one tool's data inside another tool's page is that tool's widget — the host passes identifiers and gets nothing back; never copy an owner's model (terms, windows, visibility rules) into another service, never re-draw one owner's breakdown per host: projects-ui composes consumption from projects-api's derived `currentPeriod` and hours-api's summary, hours-ui's `./HostHours` is `hours.hostHours` (see docs/adr/20261126-a-figure-set-against-another-owners-figure-is-composed-by-the-screen-of-the-owner-of-the-comparison-and-a-panel-about-one-tools-data-is-that-tools-widget.md) *Amended 2026-11-27: a figure derived for a day states that day beside it (projects-api's `Terms.asOf`, never an input), and every companion signal that reads today is judged on that stated day, never on a browser clock or another read.*
- [20261126] A grouping of people meant to carry no authority must not gain it where it is read, nor be answered from a copy or with someone else's authority — teams live in auth, grant nothing and are never read by the resolver, and a consumer reads members and each member's app access from auth as itself (`GET /system/teams`, scope `teams:read`, the app derived from the verified `sub`), cached at most 60 s from send and never served as "nobody"; a page read that a person drives on that channel is admitted per person (120 per 10 min) and in total (2 400 per 10 min, below auth's `teams` 3 000), while decisions are never limited per person (see docs/adr/20261126-teams-live-in-auth-grant-nothing-and-their-members-and-app-access-are-read-from-auth-by-the-consumer-as-itself.md)
- [20261126] A host that cannot answer one field must neither fail the reads that do not need it nor let the unknown stand as a value — a listing host may answer `assignees: null` for one item (amends ADR 20261110-activities-service-access-delegated-to-host), and each consumer refuses only the decision that reads it (503 `host_unavailable`), never treating `null` as a list, `[]` or nobody (see docs/adr/20261126-a-host-says-unknown-for-the-one-field-a-decision-needs-instead-of-failing-the-reads-that-do-not-need-it.md)
- [20261126] A write made from a picture older than the record it changes must be refused, not silently applied — every mutable admin write in auth carries a required body `baseVersion` checked by one conditional update (409 `version_conflict` with `currentVersion`), never by a read-then-write check, and a state change (archive, restore) is protected like a field edit (see docs/adr/20261126-auth-admin-writes-carry-their-base-version-in-the-body-because-auth-cors-exposes-no-etag.md)
- [20261222] A third-party secret a service holds to act for someone else must leave its boundary only as ciphertext — never in an answer, a log, an error body, a serialised object or a URL a log can read: AES-256-GCM under a versioned environment key (`SOCIAL_TOKEN_KEYS`, AAD = account id + key version), a redacted `Secret` wrapper whose `reveal()` is called in two places only; rejected: plain text in the database, an external secret manager, pgcrypto (see docs/adr/20261222-a-third-party-credential-a-service-must-refresh-is-stored-encrypted-at-rest-under-a-versioned-environment-key-and-is-never-returned-logged-or-put-in-a-url-a-log-can-read.md)
- [20261222] A grant returned to us (an OAuth code, a token, a callback) is consumed only by the request of the person who started its flow, once and within its window — a third-party account is completed by the signed-in person on a shell route with their JWT, against a single-use, 10-minute state bound to that person and consumed before any token call; rejected: a callback on the resource server bound by a cookie, a pasted token or one env var per account, PKCE alone (see docs/adr/20261222-a-third-party-account-is-connected-through-its-oauth-flow-completed-by-the-signed-in-person-on-a-shell-route-against-a-single-use-person-bound-state.md)
- [20261222] A recurring collection of a source that deletes its past runs as one writer per account — the tick claims the account in one statement, every data write is fenced on the live lease, the run's own end is the one unfenced write, and "running" is read from the lease, never from an open row; ADR 20261118 (monthly exchange rates, never by a scheduler) covers reference data, not observations, while its outbound rules still apply; rejected: on-demand only, an unclaimed interval, an advisory lock, a Railway cron service, meetings' job queue (see docs/adr/20261222-an-external-observation-its-source-deletes-is-collected-by-a-claimed-in-process-tick-with-a-fenced-lease-and-the-exchange-rate-rule-of-fetching-on-demand-does-not-apply.md)
- [20261222] A resource address a third party's answer names must not decide what our server fetches or what a browser loads — a thumbnail is copied from an allowlisted CDN host into our EU bucket with redirects refused, type and signature checked, size capped, never decoded or read back, and served only by a 15-minute presigned GET; rejected: the browser loading the CDN, no thumbnails, proxying the bytes through social-api (see docs/adr/20261222-social-api-copies-a-third-party-cdn-thumbnail-from-an-allowlisted-host-into-its-own-eu-bucket-unparsed-and-serves-it-only-by-presigned-get.md)
- [20261222] A provider's vocabulary must not become the shape every reader uses — a platform is a value of `social_account.platform`, and a measurement is a snapshot whose metrics are keyed by that platform's own names, so the key is always the pair (platform, metric) and a platform rename starts a new key; rejected: one table per platform, typed metric columns (see docs/adr/20261222-social-accounts-are-platform-neutral-a-platform-is-a-value-and-a-measurement-is-a-snapshot-keyed-by-the-platforms-own-metric-names.md)
- [20261221] A person's identity held by one party must not be copied into a second store that erasure cannot reach — a guest's email and name live only in projects-api; activities-api and notify-api hold an opaque guest id (or nothing) and ask the owner for the label live, showing `unknown` when it cannot answer, never a stored copy, a log, a key or a notice that names the guest; *Amended 2026-12-23: a guest's address reaches notify-api for one send and is not kept there, and activities-api shows a ticket owner's name and address from projects-api's live answer and stores neither (see § Amendment 2026-12-23)* (see docs/adr/20261221-a-guests-identity-lives-only-in-projects-api-and-other-services-hold-an-opaque-guest-id.md)
- [20261221] An outsider's proof of identity must be re-checked against the owner's current state on every request and must end when the owner's right ends — a guest signs in with an emailed one-time code and holds an opaque 24-hour session in projects-api, never a JWT and never an auth user; sign-out, removal, deactivation and erasure take effect on the next request, a single-use proof is never consumed by a prefetch, and a sign-in answer never differs by whether the address is listed (see docs/adr/20261221-a-guest-is-a-principal-of-projects-api-signed-in-with-an-emailed-code-and-an-opaque-session-never-an-operai-account.md)
- [20261221] A downstream service must not act on the person a caller names unless it can check the claim itself — a system route that writes for a guest or an application is authorised by its scope and `sub` only: the host decides who (the guest's session, entry, desk and project), the route enforces what (ticket only, owner only, open only), and no actor id is accepted from a user request (see docs/adr/20261221-guest-and-webhook-ticket-writes-reach-activities-api-through-projects-api-as-a-system-caller.md)
- [20261221] An outsider's surface must not inherit the chrome, session, routes or shared settings of the employees' host — the desk portal is a standalone app that compiles `@operai/ui` itself and calls only projects-api's portal routes, so each copy of a shared component or setting drifts and is rebuilt on every library bump, and every gate for an outsider lives on the server, never in the app's router (see docs/adr/20261221-the-desk-portal-is-a-standalone-app-outside-the-shell-that-compiles-operai-ui-itself.md)
