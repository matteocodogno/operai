/**
 * POST /meetings/lookup (T22) (specs/20261126-meeting-scheduling plan § API contracts; AC-6.6, AC-6.7, A1):
 * `{ ids }` (1..50) → `{ items: [{ id, title }] }` ONLY for the meetings the caller can open, by the one rule every
 * meeting route uses (`resolveAccess`: creator, Operai participant, host reader with the host's live answer, fail closed).
 *
 * Why this route exists: the task payloads carry a scheduled meeting's date-time to every reader of the task and no title
 * (A1). The title, and the link the client builds from the id, go only to someone who could open the meeting anyway. So:
 *
 *   - an id the caller cannot open, an id that does not exist (a deleted meeting is just gone) and an id whose host cannot
 *     answer are all simply ABSENT. The answer is a 200 of the same shape, never a 404 and never a per-id state, so nothing
 *     in it tells "no such meeting" from "not yours" (the same indistinguishability as the 404 of `GET /meetings/{id}`);
 *   - a meeting that cannot be a host-reader grant (not host-visible, no `meetings:access`, no host, host not registered)
 *     costs no host call, so the work done does not depend on whether the id exists beyond the one indexed query;
 *   - the host-reader candidates are asked in ONE call per host entity type with the caller's own token (the host's own
 *     live authorization, never cached), then `resolveAccess` decides from that answer: the rule lives in one place.
 *
 * Nothing is logged here (no id, no title). The order of the answer is the order of the request, duplicates removed.
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { AuthzVariables } from "../auth/authz.middleware";
import { calendarSignedIn } from "../calendar/featureSwitch";
import { db } from "../lib/db";
import { commonErrors } from "../lib/http";
import { validationHook } from "../lib/problem";
import { resolve as resolveAtHost } from "../hosts/client";
import { hostRegistry } from "../hosts/registry";
import type { ResolveResult } from "../hosts/registry";
import { callerOf } from "./caller";
import { resolveAccess, type VisibilityDeps } from "./visibility";

const MAX_IDS = 50;
const MAX_ID_LENGTH = 64;

const LookupBody = z
  .object({
    ids: z
      .array(z.string().min(1).max(MAX_ID_LENGTH))
      .min(1)
      .max(MAX_IDS)
      .openapi({ description: `Meeting ids, 1 to ${MAX_IDS}.`, example: ["cm0a1", "cm0b2"] }),
  })
  .strict();

const LookupAnswer = z.object({
  items: z.array(z.object({ id: z.string(), title: z.string() })).openapi({
    description: "Only the meetings the caller can open, in the order asked. Any other id, whatever the reason, is absent.",
  }),
});

const lookup = createRoute({
  method: "post",
  path: "/meetings/lookup",
  tags: ["Meetings"],
  summary: "The titles of the meetings the caller can open (signed in)",
  middleware: calendarSignedIn,
  request: { body: { required: true, content: { "application/json": { schema: LookupBody } } } },
  responses: {
    200: { description: "The openable meetings' titles", content: { "application/json": { schema: LookupAnswer } } },
    401: commonErrors[401],
    404: { description: "Calendar switched off" },
    422: commonErrors[422],
  },
});

export const lookupRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

lookupRouter.openapi(lookup, async (c) => {
  const ids = [...new Set(c.req.valid("json").ids)];
  const caller = callerOf(c);

  const rows = await db.meeting.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      title: true,
      creatorUserId: true,
      hostApp: true,
      hostEntityType: true,
      hostEntityId: true,
      hostVisible: true,
      participants: { where: { userId: { not: null } }, select: { userId: true } },
    },
  });
  const meetings = rows.map(({ participants, title, ...rest }) => ({
    title,
    meeting: { ...rest, participantUserIds: participants.flatMap((p) => (p.userId === null ? [] : [p.userId])) },
  }));

  // The host-reader candidates: not already decided by creator/participant, and able to be one at all.
  // Everything else costs no host call.
  const registry = hostRegistry();
  const wanted = new Map<string, { host: NonNullable<ReturnType<typeof registry.get>>; ids: Set<string> }>();
  for (const { meeting } of meetings) {
    if (meeting.creatorUserId === caller.userId || meeting.participantUserIds.includes(caller.userId)) continue;
    if (!meeting.hostVisible || !caller.holdsAccess) continue;
    if (meeting.hostApp === null || meeting.hostEntityType === null || meeting.hostEntityId === null) continue;
    const host = registry.get(meeting.hostApp, meeting.hostEntityType);
    if (!host) continue;
    const key = `${meeting.hostApp}/${meeting.hostEntityType}`;
    const entry = wanted.get(key) ?? { host, ids: new Set<string>() };
    entry.ids.add(meeting.hostEntityId);
    wanted.set(key, entry);
  }
  const answers = new Map<string, ResolveResult>();
  await Promise.all(
    [...wanted].map(async ([key, { host, ids: entityIds }]) => {
      answers.set(key, await resolveAtHost(host, caller.authorization, [...entityIds]));
    }),
  );

  // `resolveAccess` stays the one rule; it is handed the answer already fetched for its host (an uncached ask falls back to a live one).
  const deps: VisibilityDeps = {
    registry,
    resolveHost: async (host, authorization, entityIds) =>
      answers.get(`${host.app}/${host.entityType}`) ?? resolveAtHost(host, authorization, entityIds),
  };
  const openable = new Map<string, string>();
  await Promise.all(
    meetings.map(async ({ meeting, title }) => {
      const access = await resolveAccess(meeting, caller, deps);
      if (access.role !== null) openable.set(meeting.id, title);
    }),
  );

  const items = ids.flatMap((id) => {
    const title = openable.get(id);
    return title === undefined ? [] : [{ id, title }];
  });
  return c.json({ items }, 200);
});
