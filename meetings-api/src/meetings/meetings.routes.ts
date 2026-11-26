import { OpenAPIHono } from "@hono/zod-openapi";
import { agendaRouter } from "../agenda/agenda.routes";
import { attachmentsRouter } from "../attachments/attachments.routes";
import { notesRouter } from "../notes/notes.routes";
import { foldersRouter } from "../folders/folders.routes";
import { noticeRetryRouter } from "../hosts/noticeRetry.routes";
import { coreRouter } from "./core.routes";
import { consentRouter } from "./consent.routes";
import { deleteRouter } from "./delete.routes";
import { listRouter } from "./list.routes";
import { lookupRouter } from "./lookup.routes";
import { participantsRouter } from "./participants.routes";
import { titleRouter } from "./title.routes";

// The meeting route groups, mounted at "/" by src/index.ts. Each group lives in its own
// file (specs/20261104-meetings tasks.md); this file only assembles the ones that belong to
// `/meetings` itself. Capture, transcript, summaries, conversation and audio are mounted by
// their own routers in index.ts.
export const meetingsRouter = new OpenAPIHono();

meetingsRouter.route("/", listRouter);
meetingsRouter.route("/", coreRouter);
meetingsRouter.route("/", titleRouter);
meetingsRouter.route("/", deleteRouter);
meetingsRouter.route("/", participantsRouter);
meetingsRouter.route("/", consentRouter);
meetingsRouter.route("/", noticeRetryRouter);
meetingsRouter.route("/", agendaRouter);
meetingsRouter.route("/", attachmentsRouter);
meetingsRouter.route("/", notesRouter);
meetingsRouter.route("/", foldersRouter);
// Behind the calendar switch (specs/20261126-meeting-scheduling T22): a stub until its task.
meetingsRouter.route("/", lookupRouter);
