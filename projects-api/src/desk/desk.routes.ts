/**
 * A project's service desk: read it, activate it and change it (specs/20261221-service-desk T6; AC-1.1, AC-1.3, AC-1.4,
 * AC-1.6; plan P9, P10, § API contracts, R-N2), its title included (specs/20261221-service-desk-portal T29, US-10).
 *
 * Reading needs `projects:access`; writing needs `project:manage` for the project's entity, as every write on a project.
 * Each write is declared as the terms routes are (`requireCapability` before the body, the entity check in the handler), so
 * the refusals come in the order of the plan's table: 401, 503 `authz_unavailable`, 403 `forbidden`, 400, 404
 * `project_not_found`, 403 `out_of_scope`, then the route's own checks. The desk routes give their 404 a code.
 *
 * Activation puts the project row under `FOR UPDATE` and re-checks its state there, before the desk row exists, so a close
 * that committed first refuses it and one that comes later waits (P10). The teams read for the default assignee is outside
 * the transaction. Nothing here names a guest in a log line or an error body (ADR 20261221-a-guests-identity-…).
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { PROJECT_MANAGE, assertCanManage, authorized, manageScope, requireCapability } from "../auth/guards";
import type { AuthzVariables } from "../auth/authz.middleware";
import { db } from "../lib/db";
import {
  IdParams,
  IdSchema,
  assertVersion,
  casMiss,
  commonErrors,
  isRecordNotFound,
  isUniqueViolation,
  requireIfMatch,
  updateIfVersion,
} from "../lib/http";
import { loadPeople } from "../lib/people";
import { ProblemError, conflict, unprocessable, validationHook } from "../lib/problem";
import { assertProjectOpen, lockProjectOpen } from "../projects/projectState";
import type { Prisma } from "../lib/generated/prisma/client";
import { deskHeaders, deskNotFound, projectNotFound } from "./answers";
import { parseDeskTitle, TITLE_MAX } from "./deskTitle";
import { DeskViewSchema, deskInclude, onProjectSelect, standingOnProject, standingWithoutTeams, toDeskView } from "./deskView";

const ACTIVATE = "a desk";
const CHANGE = "changes to a desk";

const ActivateDeskSchema = z.object({ defaultAssigneeId: IdSchema }).strict();

/** Why a desk's title is refused. Never holds the title. */
const TITLE_REFUSALS = {
  character: "A title cannot hold a line break or another control character",
  too_long: `A title can have at most ${TITLE_MAX} characters`,
} as const;

/** A title as it is stored (the one title rule, deskTitle.ts): empty or with nothing that can be seen becomes `null`, no title of its own. */
const TitleSchema = z.string().transform((raw, ctx) => {
  const parsed = parseDeskTitle(raw);
  if (parsed.ok) return parsed.title;
  ctx.addIssue({ code: "custom", message: TITLE_REFUSALS[parsed.reason] });
  return z.NEVER;
});

const ChangeDeskSchema = z
  .object({ active: z.boolean().optional(), defaultAssigneeId: IdSchema.optional(), title: TitleSchema.nullable().optional() })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), "Nothing to change");

const deskExists = () => conflict("desk_exists", "This project already has a service desk");
const teamsUnavailable = () =>
  new ProblemError({ status: 503, code: "teams_unavailable", detail: "Teams are unavailable; try again shortly" });

const json = (schema: z.ZodTypeAny) => ({ content: { "application/json": { schema } } });

const readDeskRoute = createRoute({
  method: "get",
  path: "/projects/{id}/desk",
  tags: ["Service desk"],
  summary: "A project's service desk, with its default assignee and its current guests (projects:access)",
  middleware: authorized,
  request: { params: IdParams },
  responses: {
    200: { description: "The desk, with its version as ETag", ...json(DeskViewSchema) },
    404: { description: "project_not_found, or desk_not_found" },
    ...commonErrors,
  },
});

const activateDeskRoute = createRoute({
  method: "post",
  path: "/projects/{id}/desk",
  tags: ["Service desk"],
  summary: "Activate a desk on a client project (project:manage for the project's entity)",
  middleware: [...authorized, requireCapability(PROJECT_MANAGE)],
  request: {
    params: IdParams,
    body: { content: { "application/json": { schema: ActivateDeskSchema } }, required: true },
  },
  responses: {
    201: { description: "The active desk, with its version as ETag", ...json(DeskViewSchema) },
    404: { description: "project_not_found" },
    409: { description: "desk_exists, or project_not_open (closed / cancelled, with `state`)" },
    422: { description: "internal_project, or assignee_not_on_project" },
    // 503 `teams_unavailable` rides with `commonErrors`.
    ...commonErrors,
  },
});

const changeDeskRoute = createRoute({
  method: "patch",
  path: "/projects/{id}/desk",
  tags: ["Service desk"],
  summary:
    "Deactivate, reactivate a desk, change its default assignee or its title (project:manage for the project's entity, If-Match " +
    "required). `title` as null, empty or with nothing that can be seen removes the desk's own. " +
    "On a closed or cancelled project only exactly `{active: false}` is accepted",
  middleware: [...authorized, requireCapability(PROJECT_MANAGE)],
  request: {
    params: IdParams,
    body: { content: { "application/json": { schema: ChangeDeskSchema } }, required: true },
  },
  responses: {
    200: { description: "The desk after the change, with its new version as ETag", ...json(DeskViewSchema) },
    404: { description: "project_not_found, or desk_not_found" },
    409: { description: "version_conflict, or project_not_open (closed / cancelled, with `state`)" },
    422: { description: "assignee_not_on_project" },
    428: { description: "precondition_required" },
    // 503 `teams_unavailable` rides with `commonErrors`.
    ...commonErrors,
  },
});

export const deskRouter = new OpenAPIHono<{ Variables: AuthzVariables }>({ defaultHook: validationHook });

deskRouter.openapi(readDeskRoute, async (c) => {
  const { id } = c.req.valid("param");
  const project = await db.project.findUnique({
    where: { id },
    select: { entity: true, ...onProjectSelect, serviceDesk: { include: deskInclude } },
  });
  if (!project) throw projectNotFound();
  const desk = project.serviceDesk;
  if (!desk) throw deskNotFound();
  const [onProject, { person }] = await Promise.all([
    standingOnProject(project, desk.defaultAssigneeId),
    loadPeople(c, [desk.defaultAssigneeId]),
  ]);
  deskHeaders(c, desk.version);
  return c.json(
    toDeskView(desk, {
      assignee: person(desk.defaultAssigneeId),
      onProject,
      canManage: manageScope(c).includes(project.entity),
    }),
    200,
  );
});

deskRouter.openapi(activateDeskRoute, async (c) => {
  const { id } = c.req.valid("param");
  const { defaultAssigneeId } = c.req.valid("json");
  const project = await db.project.findUnique({
    where: { id },
    select: { type: true, state: true, entity: true, ...onProjectSelect, serviceDesk: { select: { id: true } } },
  });
  if (!project) throw projectNotFound();
  assertCanManage(c, project.entity);
  if (project.serviceDesk) throw deskExists();
  if (project.type === "internal") {
    throw unprocessable("An internal project has no client and takes no service desk", {}, "internal_project");
  }
  assertProjectOpen(project.state, ACTIVATE);
  const onProject = await standingOnProject(project, defaultAssigneeId);
  if (onProject === null) throw teamsUnavailable();
  if (!onProject) {
    throw unprocessable("The default assignee must be on the project", {}, "assignee_not_on_project");
  }

  const row = await db
    .$transaction(async (tx) => {
      // The checks above read the project without a lock: re-read its state under the row lock, before the desk exists.
      await lockProjectOpen(tx, id, ACTIVATE);
      return tx.serviceDesk.create({
        data: { projectId: id, defaultAssigneeId, createdById: c.get("userId") },
        include: deskInclude,
      });
    })
    .catch((error: unknown) => {
      // The unique index on `service_desk.projectId` refused a second desk for the project.
      throw isUniqueViolation(error) ? deskExists() : error;
    });
  const { person } = await loadPeople(c, [defaultAssigneeId]);
  deskHeaders(c, row.version);
  return c.json(toDeskView(row, { assignee: person(defaultAssigneeId), onProject: true, canManage: true }), 201);
});

deskRouter.openapi(changeDeskRoute, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const expected = requireIfMatch(c);
  const project = await db.project.findUnique({
    where: { id },
    select: { entity: true, state: true, ...onProjectSelect, serviceDesk: { include: deskInclude } },
  });
  if (!project) throw projectNotFound();
  assertCanManage(c, project.entity);
  const desk = project.serviceDesk;
  if (!desk) throw deskNotFound();

  // Deactivation is the one write a closed or cancelled project still takes, and only as the whole body (P10): the rule reads
  // the request, so a mixed body is refused as a whole and "nothing changes" holds for each of its parts, a title beside
  // `active: false` included (AC-10.6). Any member but `active` disqualifies, one added later too. It also runs before
  // the version check, so a manager holding an old card is told the project is closed, not that the desk changed.
  const deactivationOnly = body.active === false && Object.keys(body).length === 1;
  if (!deactivationOnly) assertProjectOpen(project.state, CHANGE);
  assertVersion(desk.version, expected);

  const { defaultAssigneeId, title } = body;
  if (defaultAssigneeId !== undefined) {
    const standing = await standingOnProject(project, defaultAssigneeId);
    if (standing === null) throw teamsUnavailable();
    if (!standing) throw unprocessable("The default assignee must be on the project", {}, "assignee_not_on_project");
  }

  const reactivating = body.active === true && !desk.active;
  const deactivating = body.active === false && desk.active;
  const data: Prisma.ServiceDeskUncheckedUpdateInput = {
    ...(body.active !== undefined ? { active: body.active } : {}),
    ...(reactivating ? { activatedAt: new Date(), deactivatedAt: null } : {}),
    ...(deactivating ? { deactivatedAt: new Date() } : {}),
    ...(defaultAssigneeId !== undefined ? { defaultAssigneeId } : {}),
    ...(title !== undefined ? { title } : {}),
    version: { increment: 1 },
  };
  // Compare-and-set on the version: of two saves of the same version only one matches. It is also what takes the desk row's
  // lock, which orders a deactivation against an add to the list (P12).
  const where = { id: desk.id, version: expected };
  const row = deactivationOnly
    ? await updateIfVersion(
        () => db.serviceDesk.update({ where, data, include: deskInclude }),
        () => db.serviceDesk.findUnique({ where: { id: desk.id }, select: { version: true } }),
        deskNotFound,
      )
    : await db.$transaction(async (tx) => {
        // The checks above read the project without a lock: re-check its state under the row lock, before the desk row is
        // touched (project row first, then desk row), so a close that committed meanwhile refuses the write.
        await lockProjectOpen(tx, id, CHANGE);
        try {
          return await tx.serviceDesk.update({ where, data, include: deskInclude });
        } catch (error) {
          if (!isRecordNotFound(error)) throw error;
          throw casMiss(await tx.serviceDesk.findUnique({ where: { id: desk.id }, select: { version: true } }), deskNotFound);
        }
      });

  // The standing the answer shows: just checked for a new assignee; for a deactivation no team is read (AC-1.8), so with a team
  // attached it can be `null`, "not looked at", and the card keeps what it already knew.
  const onProject =
    defaultAssigneeId !== undefined
      ? true
      : deactivationOnly
        ? standingWithoutTeams(project, row.defaultAssigneeId)
        : await standingOnProject(project, row.defaultAssigneeId);
  const { person } = await loadPeople(c, [row.defaultAssigneeId]);
  deskHeaders(c, row.version);
  return c.json(toDeskView(row, { assignee: person(row.defaultAssigneeId), onProject, canManage: true }), 200);
});
