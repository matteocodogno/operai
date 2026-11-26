# 20261126 — Invitee email addresses are stored on the meeting participant as a snapshot of the invitation, an explicit exception to live identity resolution; a CRM contact is copied without a link

**Date:** 2026-11-26  
**Status:** Proposed — specs/20261126-meeting-scheduling plan.md § Data model and § Atomicity, ADR candidate C6; the owner accepts it.  
**Deciders:** The architect proposed it in the plan; the owner decides. Spec D11 (a picked CRM contact is copied, no link kept) is the owner's.  
**Project:** Operai  
**Relates to:** [ADR 20260807-live-identity-resolution-by-id-fail-soft](20260807-live-identity-resolution-by-id-fail-soft.md) (this is a stated **exception** to it, in the way its point 5 treats the collaborator email), [ADR 20261126-calendar-events-are-made-as-the-caller-through-domain-wide-delegation-confined-to-their-own-calendar-and-the-availability-of-the-people-they-invite](20261126-calendar-events-are-made-as-the-caller-through-domain-wide-delegation-confined-to-their-own-calendar-and-the-availability-of-the-people-they-invite.md), [ADR 20261104-meetings-tool-shape-visibility-by-participation](20261104-meetings-tool-shape-visibility-by-participation.md)

---

## Context

ADR 20260807-live-identity-resolution says an identity is resolved live by id and never denormalised, because a stored name carries a claim
about whether an account is still active. Scheduling needs addresses that are not that kind of fact. A Google event has attendees identified
by email: invitations went to those addresses, and Google's answers (accepted, declined) come back keyed by them. The sync maps an answer to a
participant by the address that was invited; the recording notice and the meeting's change are tied to that address list; and a background
job must not need the invitee's (or a departed person's) account to know whom the event was sent to. External participants have no
account at all, and a CRM contact may later be changed or erased independently (spec AC-2.6).

## Decision

We decided that **`meeting_participant.email` is stored on the participant as a snapshot of the invitation**, lower-case, and that **an
external participant picked from the CRM is copied (name, organisation, email) with no reference to the contact**.

1. **What is stored.** `meeting_participant.email` (nullable; null on an unscheduled meeting and on a participant never invited) is the
   address the invitation went to, lower-cased on write, with a CHECK on its shape and a unique index per meeting where it is set. It is a
   fact about the event ("this address was invited"), not an attribute of the person. `answer` / `answeredAt` are matched to it by the
   lower-cased address; an attendee in Google that is not a participant is ignored.
2. **Operai participants' addresses** are taken from the directory at scheduling time (as the caller, the active roster) and stored as
   invited. A later change of the person's address in `auth` does not change who was invited; the participant's *name and status* are still
   resolved live by id as before (ADR 20260807 is unchanged for them).
3. **Externals** are typed or picked from a host's `invitees` answer. Picking copies name, organisation and email into a plain external
   participant and **keeps no reference to the contact**: `meeting_participant` has no CRM-contact column, pinned by the schema test
   (AC-2.6). The two erasure paths stay separate (spec D11): erasing a CRM contact does not touch a meeting, and erasing a meeting does
   not touch the CRM.
4. **Duplicates.** The same address may not be invited twice on one meeting (unique index). The shape validator does not compare an Operai
   user's directory email with an external's address; the scheduling route does (a duplicate is a 422 on that participant).
5. **Who sees it.** External participants' addresses are visible to every reader of the meeting (the spec is silent on narrowing this); the
   OWASP pass (T62) judges it. They are never logged.
6. **Lifetime.** The address lives and dies with the participant row (cascade on the meeting; the existing erase path). It is never
   resolved live and never refreshed from `auth` or the CRM.

## Failure shape

**A record's claim about the present being frozen from the past, or a historical fact being rewritten as the present.** A denormalised
copy of an identity attribute goes stale and is later read as if current (the "name carries a truth claim about the account" failure of ADR
20260807). The mirror failure is rewriting a historical fact from live data: re-resolving *who was invited to this event* from today's
directory makes the record lie about what was sent, loses the key by which answers return, and ties the event to an account that may be gone.
A third form: a copy of someone else's data made "for convenience" that keeps a pointer to its source, so the source's erasure or edit now
reaches into records it has no business touching.

Mirror positions. **Identity vs event fact:** an attribute describing a person (name, status) is resolved live; a fact describing what was
done at a time (this address was invited) is stored as done. **Copy vs link:** when a value is copied from another owner, decide that it is
copied *without* a reference; do not leave an id "just in case". **Read vs write:** the stored address is used to match answers coming in
and is never written back to a directory or CRM. **Create vs delete:** the snapshot is erased with its owner, not before, not after.
Recognise the shape wherever a new field asks "can I just store the email/name here?": is it a description of the person (live) or the record
of an act (snapshot)?

## Rejected

- **Resolve invitee addresses live from `auth` each time they are needed** (ADR 20260807 as written). Fails for externals (no account); a
  background job could not tell whom an event was sent to once the account was gone or its address changed; and an answer from Google
  could no longer be matched to the address it was invited at.
- **Store a reference to the CRM contact and read the contact live.** A contact's later edit or erasure would change or remove a meeting's
  participant (AC-2.6), and meetings would again read CRM data it must not (the non-goal of specs/20261104-meetings).
- **A separate `invitee` table.** One more row per participant with the same lifetime and the same uniqueness, and a second place for the
  erase path to forget.
- **Store the addresses only on the Google event and read them back.** Google is not the system of record for the participant list (the
  sync could not distinguish a person removed in Operai from one never added), and every read would cost a call.

## Consequences

**Positive:**
- Answers from Google map to participants without any lookup; the background paths need no account.
- Contact erasure and meeting erasure stay independent (AC-2.6).

**Negative / trade-offs:**
- An invitee whose directory address changes after the invitation keeps the old one on the meeting until it is re-invited; Operai
  participants' names and statuses stay live while their invited address is a snapshot, which is a deliberate split inside one row.
- More personal data at rest in meetings-api: invitees' and externals' addresses (data minimisation: meeting-lifetime only).

**Risks:**
- A future feature that reads `email` as if it were the person's current address would repeat the stale-claim failure: use it only for
  matching and display of the invitation.
- Externals' addresses visible to all readers of a meeting (item 5) are an open point for the OWASP pass.

## Compliance notes

- GDPR / nFADP impact: low to medium: email addresses of external persons are stored with a meeting, with no new purpose (the invitation)
  and the meeting's own erase path as the way out; never logged; never sent to a third party other than Google as the invitation.
- Data residency: addresses stay in meetings-api's database; Google receives them as invitees (the user's own Workspace).
- Audit trail: not required.

---

*Specs: specs/20261126-meeting-scheduling (plan § Data model, § Atomicity; AC-2.1 to AC-2.6, D11). Proposed; review and amend before accepting.*
