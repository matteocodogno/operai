/**
 * A guest reads their desk's tickets (specs/20261221-service-desk-portal T11; AC-4.1..4.5, AC-5.9, AC-6.8; plan § "portal
 * API", R-A1, R-G2, R-G3): the list, one ticket and a download link, and (T12; AC-5.1..5.7, AC-5.10, R-B2, R-B4, R-N2,
 * R-G4) the guest's writes, against a fake activities-api
 * that answers as the real routes do (test-support/activitiesFake.ts), with the real database for the guest, the desk
 * and the list. Made-up data only.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { activities, arrive, authSystem, fakeFile, seedTicket } from "../../test-support/world";
import {
  captureLogs,
  db,
  listGuest,
  portal,
  removeEntry,
  resetPortalWorld,
  seedDesk,
  sessionFor,
} from "../../test-support/portal";

const { openDeskTicket, setDeskTicketSettingsForTests } = await import("../deskTickets");

const TESS = "tess@client.test";
const UGO = "ugo@client.test";

beforeEach(async () => {
  await resetPortalWorld();
  setDeskTicketSettingsForTests({ timeoutMs: 60 });
});
afterEach(() => setDeskTicketSettingsForTests(null));

/** A desk with Tess (named "Tess Client" on it) and Ugo (no name), and Tess signed in. */
async function world() {
  const { project, desk } = await seedDesk();
  const tess = await listGuest(desk.id, TESS);
  const ugo = await listGuest(desk.id, UGO);
  await db.serviceDeskEntry.update({ where: { deskId_guestId: { deskId: desk.id, guestId: tess.id } }, data: { name: "Tess Client" } });
  return { project, desk, tess, ugo, cookie: await sessionFor(tess.id) };
}

const TESS_OWNER = { kind: "guest", name: "Tess Client", email: TESS };
const UGO_OWNER = { kind: "guest", name: null, email: UGO };

const tickets = (deskId: string) => `/portal/v1/desks/${deskId}/tickets`;
const list = (deskId: string, cookie: string | null, query = "") => portal("GET", `${tickets(deskId)}${query}`, { cookie });
const read = (deskId: string, ticketId: string, cookie: string | null) => portal("GET", `${tickets(deskId)}/${ticketId}`, { cookie });
const link = (deskId: string, ticketId: string, fileId: string, cookie: string | null) =>
  portal("GET", `${tickets(deskId)}/${ticketId}/files/${fileId}/url`, { cookie });

const titles = (res: { json: { items: { title: string }[] } }) => res.json.items.map((item) => item.title);
const at = (minute: number) => `2026-12-23T10:${String(minute).padStart(2, "0")}:00.000Z`;

const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "It does not open." }] }] };

/** A refusal without what differs by nature: the path asked. */
const body = (res: { status: number; json: Record<string, unknown> }) => {
  const { instance: _instance, ...rest } = res.json;
  return { status: res.status, ...rest };
};

describe("the list of a desk's tickets (AC-4.1)", () => {
  it("holds every ticket of the desk, whoever opened it, and none of another project", async () => {
    const { project, desk, tess, ugo, cookie } = await world();
    const mine = seedTicket({ projectId: project.id, ownerGuestId: tess.id, title: "Mine", createdAt: at(1), byService: true });
    const theirs = seedTicket({ projectId: project.id, ownerGuestId: ugo.id, title: "Another guest's", createdAt: at(2), byService: true, state: "in_progress" });
    const colleagues = seedTicket({ projectId: project.id, ownerGuestId: ugo.id, title: "Opened by wellD", createdAt: at(3), state: "done" });
    // As the webhook does: no session, the same path.
    const webhook = await openDeskTicket(desk, { ownerGuestId: tess.id, title: "Opened by an application" });
    const other = await seedDesk({ name: "Somebody else's" });
    seedTicket({ projectId: other.project.id, ownerGuestId: tess.id, title: "Not of this desk" });

    const res = await list(desk.id, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.json).toEqual({
      items: [
        { id: colleagues.id, title: "Opened by wellD", state: "done", openedAt: at(3), owner: UGO_OWNER },
        { id: theirs.id, title: "Another guest's", state: "in_progress", openedAt: at(2), owner: UGO_OWNER },
        { id: mine.id, title: "Mine", state: "open", openedAt: at(1), owner: TESS_OWNER },
        { id: webhook.ticket.id, title: "Opened by an application", state: "open", openedAt: "2026-12-23T10:00:00.000Z", owner: TESS_OWNER },
      ],
      nextCursor: null,
    });
  });

  it("asks activities-api for the desk's own project, as the service, once", async () => {
    const { project, desk, cookie } = await world();
    // Nothing the request names chooses the project.
    expect((await list(desk.id, cookie, "?projectId=another-project&hostId=x")).json).toEqual({ items: [], nextCursor: null });
    expect(activities.requests).toHaveLength(1);
    const sent = activities.requests[0]!;
    expect([sent.method, sent.path, sent.redirect]).toEqual(["GET", "/system/v1/desk-tickets", "manual"]);
    expect(sent.authorization).toStartWith("Bearer ");
    expect(sent.query).toEqual({ projectId: project.id, limit: "50" });
  });

  it("`state=open` is what is not done, `state=done` what is (AC-4.2)", async () => {
    const { project, desk, tess, cookie } = await world();
    for (const [minute, state] of [[1, "open"], [2, "in_progress"], [3, "done"]] as const) {
      seedTicket({ projectId: project.id, ownerGuestId: tess.id, title: state, state, createdAt: at(minute) });
    }
    expect(titles(await list(desk.id, cookie, "?state=open"))).toEqual(["in_progress", "open"]);
    expect(titles(await list(desk.id, cookie, "?state=done"))).toEqual(["done"]);
    expect(activities.requests.map((r) => r.query["state"])).toEqual(["open", "done"]);
  });

  it("pages by the cursor and the limit", async () => {
    const { project, desk, tess, cookie } = await world();
    for (const minute of [1, 2, 3]) seedTicket({ projectId: project.id, ownerGuestId: tess.id, title: `t${minute}`, createdAt: at(minute) });
    const first = await list(desk.id, cookie, "?state=open&limit=2");
    expect(titles(first)).toEqual(["t3", "t2"]);
    expect(typeof first.json.nextCursor).toBe("string");
    const second = await list(desk.id, cookie, `?state=open&limit=2&cursor=${first.json.nextCursor}`);
    expect(titles(second)).toEqual(["t1"]);
    expect(second.json.nextCursor).toBeNull();
  });

  it.each(["state=closed", "state=", "limit=0", "limit=51", "limit=x", "cursor=", `cursor=${"a".repeat(201)}`])(
    "refuses `%s` without asking activities-api",
    async (query) => {
      const { desk, cookie } = await world();
      const res = await list(desk.id, cookie, `?${query}`);
      expect([res.status, res.json.code]).toEqual([400, "validation_failed"]);
      expect(activities.requests).toHaveLength(0);
    },
  );

  it("passes on activities-api's refusal of a cursor it did not write", async () => {
    const { desk, cookie } = await world();
    const res = await list(desk.id, cookie, "?cursor=nonsense");
    expect([res.status, res.json.code, res.json.field]).toEqual([400, "validation_failed", "cursor"]);
    expect(res.text).not.toContain("activities-api's own words");
  });
});

describe("the owner of a ticket (AC-4.3, R-A1)", () => {
  async function ownerOf(ownerGuestId: (w: Awaited<ReturnType<typeof world>>) => Promise<string> | string) {
    const w = await world();
    const ticket = seedTicket({ projectId: w.project.id, ownerGuestId: await ownerGuestId(w) });
    const one = await read(w.desk.id, ticket.id, w.cookie);
    const all = await list(w.desk.id, w.cookie);
    expect([one.status, all.status]).toEqual([200, 200]);
    expect(all.json.items[0].owner).toEqual(one.json.owner);
    return { owner: one.json.owner, text: one.text + all.text };
  }

  it("is the entry's name on this desk with the address", async () => {
    expect((await ownerOf((w) => w.tess.id)).owner).toEqual(TESS_OWNER);
  });

  it("is the address alone for an entry without a name", async () => {
    expect((await ownerOf((w) => w.ugo.id)).owner).toEqual(UGO_OWNER);
  });

  it("keeps the name of an owner since removed from the desk", async () => {
    const { owner } = await ownerOf(async (w) => {
      await removeEntry(w.desk.id, w.ugo.id);
      return w.ugo.id;
    });
    expect(owner).toEqual(UGO_OWNER);
  });

  it("takes the name from this desk, never from another desk that lists the same guest", async () => {
    const { owner, text } = await ownerOf(async (w) => {
      const other = await seedDesk({ name: "Other" });
      await listGuest(other.desk.id, UGO);
      await db.serviceDeskEntry.update({ where: { deskId_guestId: { deskId: other.desk.id, guestId: w.ugo.id } }, data: { name: "Ugo elsewhere" } });
      return w.ugo.id;
    });
    expect(owner).toEqual(UGO_OWNER);
    expect(text).not.toContain("Ugo elsewhere");
  });

  it("is `former` for an erased guest, with nothing of theirs, even where a name was left behind", async () => {
    const { owner, text } = await ownerOf(async (w) => {
      await db.serviceDeskEntry.update({ where: { deskId_guestId: { deskId: w.desk.id, guestId: w.ugo.id } }, data: { name: "Left behind" } });
      await db.deskGuest.update({ where: { id: w.ugo.id }, data: { email: null, erasedAt: new Date() } });
      return w.ugo.id;
    });
    expect(owner).toEqual({ kind: "former" });
    expect(text).not.toContain("Left behind");
  });

  it("is `unknown`, never `former` and never an address read elsewhere, where this desk has no entry", async () => {
    const { owner, text } = await ownerOf(async () => {
      const other = await seedDesk({ name: "Other" });
      const stranger = await listGuest(other.desk.id, "stranger@client.test");
      return stranger.id;
    });
    expect(owner).toEqual({ kind: "unknown" });
    expect(text).not.toContain("stranger@client.test");
  });

  it("is `unknown` for an id that is no guest at all", async () => {
    expect((await ownerOf(() => "guest-nowhere")).owner).toEqual({ kind: "unknown" });
  });

  it("is never made up when the list cannot be read: 500, and nothing of the database's own words in the log", async () => {
    const w = await world();
    const ticket = seedTicket({ projectId: w.project.id, ownerGuestId: w.ugo.id });
    // The owner's read alone selects the entry's name: without the column it fails and the gate's read does not.
    await db.$executeRawUnsafe(`ALTER TABLE service_desk_entry RENAME COLUMN name TO name_away`);
    try {
      for (const ask of [() => list(w.desk.id, w.cookie), () => read(w.desk.id, ticket.id, w.cookie)]) {
        const { result, lines } = await captureLogs(ask);
        expect(result.status).toBe(500);
        expect(result.headers.get("cache-control")).toBe("no-store");
        expect(result.text).not.toContain("unknown");
        expect(lines).toContain("A guest read or write failed (P2022)");
        expect(lines).not.toContain("service_desk_entry");
        expect(lines + result.text).not.toContain(UGO);
      }
    } finally {
      await db.$executeRawUnsafe(`ALTER TABLE service_desk_entry RENAME COLUMN name_away TO name`);
    }
  });
});

const TICKET_KEYS = ["description", "editable", "files", "id", "mine", "openedAt", "owner", "state", "title"];
const FILE_KEYS = ["id", "kind", "name", "removable", "size", "type", "uploadedAt"];

describe("one ticket (AC-4.3, AC-4.4)", () => {
  it("holds its title, description, stored files, state, owner and date", async () => {
    const { project, desk, tess, cookie } = await world();
    const guests = fakeFile({ kind: "image", name: "screen.png", type: "image/png", size: 1200 });
    const colleagues = fakeFile({ uploadedByGuest: false, name: "answer.pdf" });
    const pending = fakeFile({ status: "pending", name: "never-arrived.pdf" });
    const ticket = seedTicket({ projectId: project.id, ownerGuestId: tess.id, title: "Broken", description: DOC, files: [guests, colleagues, pending] });

    const res = await read(desk.id, ticket.id, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.json).toEqual({
      id: ticket.id,
      title: "Broken",
      state: "open",
      openedAt: ticket.createdAt,
      owner: TESS_OWNER,
      description: DOC,
      files: [
        { id: guests.id, kind: "image", name: "screen.png", type: "image/png", size: 1200, uploadedAt: guests.uploadedAt, removable: true },
        { id: colleagues.id, kind: "attachment", name: "answer.pdf", type: "application/pdf", size: 3, uploadedAt: colleagues.uploadedAt, removable: false },
      ],
      mine: true,
      editable: true,
    });
    expect(activities.requests[0]!.path).toBe(`/system/v1/desk-tickets/${ticket.id}`);
    expect(activities.requests[0]!.query).toEqual({ projectId: project.id });
  });

  it("carries no member of the inside of Operai, whatever activities-api sends (the key sets)", async () => {
    const { desk, tess, cookie } = await world();
    const inside = { assigneeUserId: "user-inside", participants: ["user-inside"], dueDate: "2027-01-01", blockedBy: ["task-inside"], startedBy: "user-inside", projectId: "project-inside" };
    const file = { id: "f-1", kind: "attachment", name: "a.pdf", type: "application/pdf", size: 3, uploadedAt: at(1), uploadedByGuest: true };
    const ticket = { id: "t-1", title: "x", state: "open", createdAt: at(1), ownerGuestId: tess.id, description: null };
    activities.script.push({ reply: { status: 200, body: { ...ticket, ...inside, files: [{ ...file, uploadedBy: { id: "user-inside" } }] } } });
    const one = await read(desk.id, "t-1", cookie);
    expect(Object.keys(one.json).sort()).toEqual(TICKET_KEYS);
    expect(Object.keys(one.json.files[0]).sort()).toEqual(FILE_KEYS);

    const { description: _description, ...summary } = ticket;
    activities.script.push({ reply: { status: 200, body: { items: [{ ...summary, ...inside }], nextCursor: null, total: 9 } } });
    const all = await list(desk.id, cookie);
    expect(Object.keys(all.json).sort()).toEqual(["items", "nextCursor"]);
    expect(Object.keys(all.json.items[0]).sort()).toEqual(["id", "openedAt", "owner", "state", "title"]);
    expect(one.text + all.text).not.toContain("inside");
  });

  /** What Tess may do with a ticket of her desk: own or Ugo's, in a state, on a project in a state. */
  async function offered(owner: "tess" | "ugo", state: "open" | "in_progress" | "done", project: "active" | "on_hold" | "closed" | "cancelled" = "active") {
    const w = await world();
    if (project !== "active") {
      await db.project.update({ where: { id: w.project.id }, data: { state: project, ...(project === "on_hold" ? { stateBeforeHold: "active" } : {}) } });
    }
    const files = [fakeFile(), fakeFile({ uploadedByGuest: false })];
    const ticket = seedTicket({ projectId: w.project.id, ownerGuestId: w[owner].id, state, files });
    const res = await read(w.desk.id, ticket.id, w.cookie);
    expect(res.status).toBe(200);
    return { mine: res.json.mine, editable: res.json.editable, removable: res.json.files.map((f: { removable: boolean }) => f.removable) };
  }

  it("is editable, and a guest's file removable, only on the caller's own open ticket of an open project (R-G3)", async () => {
    expect(await offered("tess", "open")).toEqual({ mine: true, editable: true, removable: [true, false] });
  });

  it.each([
    ["tess", "in_progress", "active"],
    ["tess", "done", "active"],
    ["tess", "open", "closed"],
    ["tess", "open", "cancelled"],
  ] as const)("is read-only for its owner: %s, %s, project %s", async (owner, state, project) => {
    expect(await offered(owner, state, project)).toEqual({ mine: true, editable: false, removable: [false, false] });
  });

  it("stays editable while the project is on hold", async () => {
    expect(await offered("tess", "open", "on_hold")).toEqual({ mine: true, editable: true, removable: [true, false] });
  });

  it("is read-only for a guest who does not own it", async () => {
    expect(await offered("ugo", "open")).toEqual({ mine: false, editable: false, removable: [false, false] });
  });
});

describe("what a guest asks for and may not see (AC-4.5, AC-6.8)", () => {
  it("another desk's ticket and no ticket at all are the same 404, byte for byte", async () => {
    const { desk, tess, cookie } = await world();
    const other = await seedDesk({ name: "Somebody else's" });
    const foreign = seedTicket({ projectId: other.project.id, ownerGuestId: tess.id, files: [fakeFile()] });
    const fileId = foreign.files[0]!.id;
    const nothing = crypto.randomUUID();

    const theirs = await read(desk.id, foreign.id, cookie);
    const none = await read(desk.id, nothing, cookie);
    expect(theirs.status).toBe(404);
    expect(theirs.json).toMatchObject({ code: "ticket_not_found", detail: "Ticket not found" });
    expect(theirs.text.replaceAll(foreign.id, nothing)).toBe(none.text);
    expect([...theirs.headers]).toEqual([...none.headers]);

    const theirFile = await link(desk.id, foreign.id, fileId, cookie);
    const noFile = await link(desk.id, nothing, fileId, cookie);
    expect(theirFile.json.code).toBe("ticket_not_found");
    expect(theirFile.text.replaceAll(foreign.id, nothing)).toBe(noFile.text);
  });

  /** Ids activities-api refuses by their shape, and ones that would change the address it is asked at. */
  const BAD_IDS = ["a".repeat(65), "%00", "a%00b", "a.b", "a%20b", "a%2Fb", "%252E%252E", "a%3FprojectId%3Dx", "a%23b"];

  it.each(BAD_IDS)("an id of the shape `%s` is the same 404 as an unknown one, and is not asked about", async (bad) => {
    const { project, desk, tess, cookie } = await world();
    const ticket = seedTicket({ projectId: project.id, ownerGuestId: tess.id });
    const unknown = await read(desk.id, "unknown", cookie);
    const unknownFile = await link(desk.id, ticket.id, "unknown", cookie);
    activities.requests = [];

    expect(body(await read(desk.id, bad, cookie))).toEqual(body(unknown));
    expect(body(await link(desk.id, bad, "unknown", cookie))).toEqual(body(unknown));
    expect(body(await link(desk.id, ticket.id, bad, cookie))).toEqual(body(unknownFile));
    expect(activities.requests).toHaveLength(0);
    expect(unknownFile.json).toMatchObject({ status: 404, code: "file_not_found", detail: "File not found" });
  });

  it("a ticket wellD deleted is gone from the list and from its address", async () => {
    const { project, desk, tess, cookie } = await world();
    const ticket = seedTicket({ projectId: project.id, ownerGuestId: tess.id, title: "Deleted soon" });
    expect(titles(await list(desk.id, cookie))).toEqual(["Deleted soon"]);
    const never = await read(desk.id, "never-was", cookie);
    activities.tickets.delete(ticket.id);
    expect(titles(await list(desk.id, cookie))).toEqual([]);
    expect(body(await read(desk.id, ticket.id, cookie))).toEqual(body(never));
  });

  const everyRead = (deskId: string, ticketId: string, fileId: string, cookie: string | null) => [
    list(deskId, cookie),
    read(deskId, ticketId, cookie),
    link(deskId, ticketId, fileId, cookie),
  ];

  async function withTicket() {
    const w = await world();
    const file = fakeFile();
    const ticket = seedTicket({ projectId: w.project.id, ownerGuestId: w.tess.id, files: [file] });
    return { ...w, ask: (deskId = w.desk.id, cookie: string | null = w.cookie) => Promise.all(everyRead(deskId, ticket.id, file.id, cookie)) };
  }

  const refused = (answers: { status: number; json: { code: string } }[]) => answers.map((a) => [a.status, a.json.code]);
  const all = (status: number, code: string) => [[status, code], [status, code], [status, code]];

  it("without a session: 401 on every read, and activities-api is not asked", async () => {
    const { ask } = await withTicket();
    expect(refused(await ask(undefined, null))).toEqual(all(401, "sign_in_required"));
    expect(activities.requests).toHaveLength(0);
  });

  it("removed from the desk, or the desk deactivated: 404 `desk_not_found` from the next request (AC-1.7, AC-2.5)", async () => {
    const removed = await withTicket();
    expect((await removed.ask()).map((a) => a.status)).toEqual([200, 200, 200]);
    activities.requests = [];
    await removeEntry(removed.desk.id, removed.tess.id);
    expect(refused(await removed.ask())).toEqual(all(404, "desk_not_found"));
    await db.serviceDeskEntry.update({ where: { deskId_guestId: { deskId: removed.desk.id, guestId: removed.tess.id } }, data: { removedAt: null } });
    await db.serviceDesk.update({ where: { id: removed.desk.id }, data: { active: false } });
    expect(refused(await removed.ask())).toEqual(all(404, "desk_not_found"));
    expect(activities.requests).toHaveLength(0);
  });

  it("a desk the guest is not on is the same 404 as one that does not exist, and nothing is asked", async () => {
    const { ask } = await withTicket();
    const other = await seedDesk({ name: "Somebody else's" });
    await listGuest(other.desk.id, "vera@client.test");
    const theirs = await ask(other.desk.id);
    const none = await ask("no-such-desk");
    expect(refused(theirs)).toEqual(all(404, "desk_not_found"));
    expect(theirs.map(body)).toEqual(none.map(body));
    expect(activities.requests).toHaveLength(0);
  });

  it("an erased guest: 401", async () => {
    const { ask, tess } = await withTicket();
    await db.deskGuest.update({ where: { id: tess.id }, data: { email: null, erasedAt: new Date() } });
    expect(refused(await ask())).toEqual(all(401, "sign_in_required"));
    expect(activities.requests).toHaveLength(0);
  });
});

describe("a closed or cancelled project (AC-5.9, R-G2)", () => {
  it("is still read, and says no more than that it takes no new ticket, the same for both", async () => {
    const answers = [];
    for (const state of ["closed", "cancelled"] as const) {
      await resetPortalWorld();
      const { project, desk, tess, cookie } = await world();
      await db.project.update({ where: { id: project.id }, data: { state } });
      const file = fakeFile();
      seedTicket({ id: "ticket-1", projectId: project.id, ownerGuestId: tess.id, files: [{ ...file, id: "file-1" }] });
      const me = await portal("GET", "/portal/v1/me", { cookie });
      const all = await list(desk.id, cookie);
      const one = await read(desk.id, "ticket-1", cookie);
      const url = await link(desk.id, "ticket-1", "file-1", cookie);
      expect([me.status, all.status, one.status, url.status]).toEqual([200, 200, 200, 200]);
      expect(me.json.desks).toEqual([{ id: desk.id, name: "Acme portal", title: "Service desk WellD", acceptsTickets: false }]);
      answers.push([me.text.replaceAll(desk.id, "desk"), all.text, one.text, url.text]);
    }
    expect(answers[0]).toEqual(answers[1]!);
  });
});

describe("a download link", () => {
  async function withFiles() {
    const w = await world();
    const stored = fakeFile();
    const colleagues = fakeFile({ uploadedByGuest: false });
    const pending = fakeFile({ status: "pending" });
    const ticket = seedTicket({ projectId: w.project.id, ownerGuestId: w.ugo.id, files: [stored, colleagues, pending] });
    return { ...w, ticket, stored, colleagues, pending };
  }

  it("is a url and its expiry, for any stored file of a ticket of the desk", async () => {
    const { project, desk, cookie, ticket, stored, colleagues } = await withFiles();
    for (const file of [stored, colleagues]) {
      const res = await link(desk.id, ticket.id, file.id, cookie);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.json).toEqual({
        url: `http://bucket.test/activities/activities/${ticket.id}/${file.id}?X-Amz-Signature=fake`,
        expiresAt: "2026-12-23T10:01:00.000Z",
      });
    }
    expect(activities.requests[0]!.path).toBe(`/system/v1/desk-tickets/${ticket.id}/files/${stored.id}/url`);
    expect(activities.requests[0]!.query).toEqual({ projectId: project.id });
  });

  it("is 404 `file_not_found` for a file that is not stored or not this ticket's", async () => {
    const { project, desk, cookie, ticket, pending, tess } = await withFiles();
    const elsewhere = seedTicket({ projectId: project.id, ownerGuestId: tess.id, files: [fakeFile()] });
    for (const id of [pending.id, elsewhere.files[0]!.id, "no-such-file"]) {
      const res = await link(desk.id, ticket.id, id, cookie);
      expect([res.status, res.json.code]).toEqual([404, "file_not_found"]);
    }
  });

  it.each(["storage_unconfigured", "storage_unavailable"])("says files cannot be read now on %s", async (code) => {
    const { desk, cookie, ticket, stored } = await withFiles();
    activities.script.push({ reply: { status: 503, body: { code } } });
    const res = await link(desk.id, ticket.id, stored.id, cookie);
    expect([res.status, res.json.code]).toEqual([503, "storage_unavailable"]);
  });
});

describe("a read that fails is never an empty list, an empty ticket or a 404", () => {
  async function asks() {
    const w = await world();
    const file = fakeFile();
    const ticket = seedTicket({ projectId: w.project.id, ownerGuestId: w.tess.id, files: [file] });
    return [
      () => list(w.desk.id, w.cookie),
      () => read(w.desk.id, ticket.id, w.cookie),
      () => link(w.desk.id, ticket.id, file.id, w.cookie),
    ];
  }

  const FAILURES = [
    ["a 500", { reply: { status: 500 } }],
    ["a maintenance 503", { reply: { status: 503, body: { code: "maintenance" } } }],
    ["a 404 without a code, as from a route that is not there", { reply: { status: 404 } }],
    ["a redirect", { reply: { status: 302 } }],
    ["a 200 that is not JSON", { reply: { status: 200, raw: "<html></html>" } }],
    ["a 200 of another shape", { reply: { status: 200, body: { items: "none" } } }],
    ["no answer before the deadline", { lost: "hang", written: false }],
    ["a broken connection", { lost: "broken", written: false }],
    ["an answer cut in the middle", { lost: "cut", written: false }],
  ] as const;

  it.each(FAILURES)("%s: 503 `tickets_unavailable` after one send", async (_name, step) => {
    for (const ask of await asks()) {
      activities.requests = [];
      activities.script.push(step);
      const res = await ask();
      expect([res.status, res.json.code]).toEqual([503, "tickets_unavailable"]);
      expect(res.json).not.toHaveProperty("items");
      expect(res.text).not.toContain("activities-api");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(activities.requests).toHaveLength(1);
    }
  });

  it("a refused service token is `desk_unconfigured`", async () => {
    for (const ask of await asks()) {
      activities.script.push({ reply: { status: 401 } });
      const res = await ask();
      expect([res.status, res.json.code]).toEqual([503, "desk_unconfigured"]);
    }
  });

  it.each([{ baseUrl: undefined }, { tokens: null }])("without a setting (%o) is `desk_unconfigured`, before any call", async (over) => {
    const prepared = await asks();
    setDeskTicketSettingsForTests(over);
    for (const ask of prepared) {
      const res = await ask();
      expect([res.status, res.json.code]).toEqual([503, "desk_unconfigured"]);
    }
    expect(activities.requests).toHaveLength(0);
  });

  it("a token that cannot be minted is `tickets_unavailable`", async () => {
    const prepared = await asks();
    setDeskTicketSettingsForTests({ tokens: { getToken: () => Promise.reject(new TypeError("auth down")), invalidate: () => {} } });
    authSystem.tokenCalls = 0;
    for (const ask of prepared) {
      const res = await ask();
      expect([res.status, res.json.code]).toEqual([503, "tickets_unavailable"]);
    }
    expect(activities.requests).toHaveLength(0);
  });
});

// ─── Writing (T12) ───────────────────────────────────────────────────────────

const PICTURE = "7a0c1d52-6c1e-4b51-9a5e-1f0d3a9b2c11";
const PAPER = "7a0c1d52-6c1e-4b51-9a5e-1f0d3a9b2c12";
const TICKET_ID = "5f8b9d0e-2a3c-4d5e-8f90-123456789abc";

const picture = { fileId: PICTURE, kind: "image", name: "screen.png", type: "image/png", size: 1200 };
const paper = { fileId: PAPER, kind: "attachment", name: "log.pdf", type: "application/pdf", size: 3 };

const WITH_PICTURE = {
  type: "doc",
  content: [...DOC.content, { type: "image", attrs: { fileId: PICTURE, alt: null } }],
};

const create = (deskId: string, cookie: string | null, over: Record<string, unknown> = {}) =>
  portal("POST", tickets(deskId), { cookie, body: { ticketId: TICKET_ID, title: "It is broken", ...over } });
const edit = (deskId: string, ticketId: string, cookie: string | null, body: unknown) =>
  portal("PATCH", `${tickets(deskId)}/${ticketId}`, { cookie, body });
const fileRoute = (deskId: string, ticketId: string, rest: string) => `${tickets(deskId)}/${ticketId}/files${rest}`;
const addFile = (deskId: string, ticketId: string, cookie: string | null, decl: unknown) =>
  portal("POST", fileRoute(deskId, ticketId, ""), { cookie, body: decl });
const confirm = (deskId: string, ticketId: string, fileId: string, cookie: string | null) =>
  portal("POST", fileRoute(deskId, ticketId, `/${fileId}/confirm`), { cookie });
const renew = (deskId: string, ticketId: string, fileId: string, cookie: string | null) =>
  portal("POST", fileRoute(deskId, ticketId, `/${fileId}/upload`), { cookie });
const remove = (deskId: string, ticketId: string, fileId: string, cookie: string | null) =>
  portal("DELETE", fileRoute(deskId, ticketId, `/${fileId}`), { cookie });

const stored = (id = TICKET_ID) => activities.tickets.get(id)!;
const sentOf = (method: string) => activities.requests.filter((r) => r.method === method);
const coded = (res: { status: number; json: { code?: string } }) => [res.status, res.json.code];

/** Every write of one ticket, its creation apart. */
const writes = (deskId: string, ticketId: string, fileId: string, cookie: string | null) => [
  () => edit(deskId, ticketId, cookie, { title: "Changed" }),
  () => addFile(deskId, ticketId, cookie, { ...paper, fileId: crypto.randomUUID() }),
  () => confirm(deskId, ticketId, fileId, cookie),
  () => renew(deskId, ticketId, fileId, cookie),
  () => remove(deskId, ticketId, fileId, cookie),
];
const inTurn = async <T>(asks: (() => Promise<T>)[]): Promise<T[]> => {
  const answers: T[] = [];
  for (const ask of asks) answers.push(await ask());
  return answers;
};

describe("opening a ticket (AC-5.1, AC-5.4)", () => {
  it("creates it with its pictures and attachments, owned by the signed-in guest, for the default assignee", async () => {
    const { project, desk, tess, cookie } = await world();
    const res = await create(desk.id, cookie, { title: "  It is broken  ", description: WITH_PICTURE, files: [picture, paper] });

    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.json).toEqual({
      ticket: {
        id: TICKET_ID,
        title: "It is broken",
        state: "open",
        openedAt: stored().createdAt,
        owner: TESS_OWNER,
        description: WITH_PICTURE,
        files: [],
        mine: true,
        editable: true,
      },
      uploads: [PICTURE, PAPER].map((fileId) => ({
        fileId,
        url: "http://bucket.test/activities",
        fields: { key: `tasks/${fileId}` },
        expiresAt: "2026-12-23T10:01:00.000Z",
      })),
    });
    expect(sentOf("PUT")).toHaveLength(1);
    expect(sentOf("PUT")[0]!.path).toBe(`/system/v1/desk-tickets/${TICKET_ID}`);
    expect(sentOf("PUT")[0]!.body).toEqual({
      projectId: project.id,
      projectLabel: project.name,
      title: "It is broken",
      description: WITH_PICTURE,
      ownerGuestId: tess.id,
      assigneeUserId: "user-pm-ch",
      files: [picture, paper],
    });
  });

  it("needs neither a description nor a file", async () => {
    const { desk, cookie } = await world();
    const res = await create(desk.id, cookie);
    expect([res.status, res.json.ticket.description, res.json.uploads]).toEqual([201, null, []]);
  });

  it("takes a new ticket on a project on hold", async () => {
    const { project, desk, cookie } = await world();
    await db.project.update({ where: { id: project.id }, data: { state: "on_hold", stateBeforeHold: "active" } });
    expect((await create(desk.id, cookie)).status).toBe(201);
  });

  it("finishes a declared file within the hour even when a colleague has started the ticket, which then offers no removal (R-B1)", async () => {
    const { desk, cookie } = await world();
    await create(desk.id, cookie, { files: [paper] });
    stored().state = "in_progress";
    arrive(PAPER);

    const res = await confirm(desk.id, TICKET_ID, PAPER, cookie);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ id: PAPER, kind: "attachment", name: "log.pdf", type: "application/pdf", size: 3, uploadedAt: expect.any(String), removable: false });
  });

  it("answers a confirm with the file, removable while the ticket is open", async () => {
    const { desk, cookie } = await world();
    await create(desk.id, cookie, { files: [paper] });
    arrive(PAPER);
    const res = await confirm(desk.id, TICKET_ID, PAPER, cookie);
    expect([res.status, res.json.removable]).toEqual([200, true]);
    expect(Object.keys(res.json).sort()).toEqual(FILE_KEYS);
  });

  it("still says a file arrived when the ticket cannot be read after it, and offers no removal on a guess", async () => {
    const { desk, cookie } = await world();
    await create(desk.id, cookie, { files: [paper] });
    const file = { id: PAPER, kind: "attachment", name: "log.pdf", type: "application/pdf", size: 3, uploadedAt: at(1), uploadedByGuest: true };
    activities.script.push({ reply: { status: 200, body: file } }, { reply: { status: 500 } });
    const res = await confirm(desk.id, TICKET_ID, PAPER, cookie);
    expect([res.status, res.json.id, res.json.removable]).toEqual([200, PAPER, false]);
  });

  it.each(["assigneeUserId", "dueDate", "participants", "blockers", "state", "completed", "projectId", "ownerGuestId", "actingGuestId"])(
    "refuses a `%s` member and calls nothing (AC-5.3)",
    async (member) => {
      const { desk, cookie } = await world();
      const res = await create(desk.id, cookie, { [member]: "user-inside" });
      expect(coded(res)).toEqual([400, "validation_failed"]);
      expect(res.text).not.toContain("user-inside");
      expect(activities.requests).toHaveLength(0);
    },
  );

  it.each([undefined, "", "   ", "x".repeat(201), 7])("refuses the title %p and calls nothing (AC-5.2)", async (title) => {
    const { desk, cookie } = await world();
    const res = await create(desk.id, cookie, { title });
    expect(coded(res)).toEqual([400, "validation_failed"]);
    expect(res.json.field).toBe("title");
    expect(activities.requests).toHaveLength(0);
  });

  it.each(["a\u0000b", "a\ud800b"])("refuses a title no database can hold, and calls nothing", async (title) => {
    const { desk, cookie } = await world();
    const res = await create(desk.id, cookie, { title });
    expect([...coded(res), res.json.field]).toEqual([400, "validation_failed", "title"]);
    expect(activities.requests).toHaveLength(0);
  });

  it.each([
    ["ticketId", { ticketId: "not-a-uuid" }],
    ["ticketId", { ticketId: undefined }],
    ["description", { description: { text: "the webhook's form" } }],
    ["description", { description: "plain" }],
    ["description", { description: null }],
    ["files", { files: Array.from({ length: 11 }, () => ({ ...paper, fileId: crypto.randomUUID() })) }],
    ["files", { files: [paper, paper] }],
    ["files", { files: [{ ...paper, fileId: "../x" }] }],
    ["files", { files: [{ ...paper, size: 0 }] }],
    ["files", { files: [{ ...paper, uploadedByGuestId: "someone" }] }],
  ])("refuses a bad `%s` (%#) and calls nothing", async (field, over) => {
    const { desk, cookie } = await world();
    const res = await create(desk.id, cookie, over);
    expect([...coded(res), res.json.field]).toEqual([400, "validation_failed", field]);
    expect(activities.requests).toHaveLength(0);
  });

  it("answers a short refusal to a body full of nonsense, not one line per wrong thing", async () => {
    const { desk, cookie } = await world();
    const res = await create(desk.id, cookie, { files: Array.from({ length: 5000 }, () => 1) });
    expect(res.status).toBe(400);
    expect(res.text.length).toBeLessThan(500);
    const unknown = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`member${i}`, i]));
    const other = await create(desk.id, cookie, unknown);
    expect(other.status).toBe(400);
    expect(other.text.length).toBeLessThan(500);
  });

  it("refuses a description nested past anything the editor writes, instead of failing on it", async () => {
    const { desk, cookie } = await world();
    const deep = `{"ticketId":"${TICKET_ID}","title":"t","description":{"type":"doc","content":${"[".repeat(60_000)}${"]".repeat(60_000)}}}`;
    const res = await portal("POST", tickets(desk.id), { cookie, raw: deep });
    expect([...coded(res), res.json.field]).toEqual([400, "validation_failed", "description"]);
    expect(activities.requests).toHaveLength(0);
  });

  it.each([
    [422, "file_type_not_allowed", { field: "type", allowed: ["image/png"] }],
    [422, "file_too_large", { field: "size", maxBytes: 10 }],
    [422, "image_not_found", { field: "description" }],
    [400, "validation_failed", { field: "description" }],
  ] as const)("passes on activities-api's %i %s with only the members the plan names", async (status, code, members) => {
    const { desk, cookie } = await world();
    activities.script.push({ reply: { status, body: { code, ...members, detail: "inside words", errors: ["inside"], userIds: ["u"] } } });
    const res = await create(desk.id, cookie);
    expect([res.status, res.json.code]).toEqual([status, code]);
    expect(res.json).toMatchObject(members);
    expect(Object.keys(res.json).sort()).toEqual([...Object.keys(members), "code", "detail", "instance", "status", "title", "type"].sort());
    expect(res.text).not.toContain("inside");
  });

  it("answers 413 when activities-api does, never that tickets are unavailable", async () => {
    const { desk, cookie } = await world();
    activities.script.push({ reply: { status: 413 } });
    const res = await create(desk.id, cookie);
    expect([res.status, res.json.code]).toEqual([413, undefined]);
    expect(sentOf("PUT")).toHaveLength(1);
  });
});

describe("opening it twice (R-N1, R-N2, R-G4)", () => {
  it("makes one ticket and one notification when the answer is lost after the write", async () => {
    const { desk, cookie } = await world();
    activities.script.push({ lost: "broken", written: true });
    const res = await create(desk.id, cookie);
    expect([res.status, res.json.ticket.id]).toEqual([200, TICKET_ID]);
    expect([activities.tickets.size, activities.assigned.length]).toEqual([1, 1]);
  });

  it("answers the same form sent again with 200 and new links for what is still pending", async () => {
    const { desk, cookie } = await world();
    const first = await create(desk.id, cookie, { files: [picture, paper], description: WITH_PICTURE });
    arrive(PAPER);
    await confirm(desk.id, TICKET_ID, PAPER, cookie);

    const again = await create(desk.id, cookie, { files: [picture, paper], description: WITH_PICTURE });
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.json.uploads.map((u: { fileId: string }) => u.fileId)).toEqual([PICTURE]);
    expect(again.json.ticket.files.map((f: { id: string }) => f.id)).toEqual([PAPER]);
    expect(activities.assigned).toHaveLength(1);
  });

  it("answers one identical 409 for other content, an internal task's id and another guest's ticket", async () => {
    const { project, desk, ugo, cookie } = await world();
    await create(desk.id, cookie);
    const other = await create(desk.id, cookie, { title: "Another title" });
    expect(coded(other)).toEqual([409, "id_taken"]);

    // An internal task and another guest's ticket: nothing tells them apart from the guest's own with other content.
    for (const over of [{ ownerGuestId: ugo.id, byService: false }, { ownerGuestId: ugo.id, byService: true, title: "It is broken" }]) {
      seedTicket({ id: TICKET_ID, projectId: project.id, ...over });
      const res = await create(desk.id, cookie);
      expect(res.text).toBe(other.text);
    }
    expect(activities.assigned).toHaveLength(1);
  });

  it("says tickets are unavailable after two sends without an answer", async () => {
    const { desk, cookie } = await world();
    activities.script.push({ lost: "hang", written: false }, { lost: "broken", written: false });
    const res = await create(desk.id, cookie);
    expect(coded(res)).toEqual([503, "tickets_unavailable"]);
    expect(sentOf("PUT")).toHaveLength(2);
  });
});

describe("editing one's own open ticket (AC-5.5)", () => {
  async function mine() {
    const w = await world();
    await create(w.desk.id, w.cookie, { description: DOC });
    activities.requests = [];
    return w;
  }

  it("saves the title and the description, and answers the ticket", async () => {
    const { project, desk, tess, cookie } = await mine();
    const next = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Now with more." }] }] };
    const res = await edit(desk.id, TICKET_ID, cookie, { title: " New title ", description: next });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id: TICKET_ID, title: "New title", description: next, owner: TESS_OWNER, mine: true, editable: true });
    expect(Object.keys(res.json).sort()).toEqual(TICKET_KEYS);
    expect(sentOf("PATCH")[0]!.body).toEqual({ projectId: project.id, actingGuestId: tess.id, title: "New title", description: next });
  });

  it("sends only what changed, and the last save stands (D47)", async () => {
    const { desk, cookie } = await mine();
    await edit(desk.id, TICKET_ID, cookie, { title: "First" });
    const res = await edit(desk.id, TICKET_ID, cookie, { title: "Second" });
    expect([res.json.title, res.json.description]).toEqual(["Second", DOC]);
    expect(Object.keys(sentOf("PATCH")[1]!.body).sort()).toEqual(["actingGuestId", "projectId", "title"]);
  });

  it.each([{ state: "done" }, { completed: true }, { assigneeUserId: "u" }, { files: [] }, { actingGuestId: "g" }, { title: "  " }, { description: null }])(
    "refuses %p and calls nothing (AC-5.3, AC-5.8)",
    async (body) => {
      const { desk, cookie } = await mine();
      expect(coded(await edit(desk.id, TICKET_ID, cookie, body))).toEqual([400, "validation_failed"]);
      expect(activities.requests).toHaveLength(0);
    },
  );

  it("adds a file and removes it", async () => {
    const { project, desk, tess, cookie } = await mine();
    const added = await addFile(desk.id, TICKET_ID, cookie, paper);
    expect([added.status, added.json.fileId, Object.keys(added.json).sort()]).toEqual([201, PAPER, ["expiresAt", "fields", "fileId", "url"]]);
    expect(sentOf("POST")[0]!.body).toEqual({ projectId: project.id, actingGuestId: tess.id, file: paper });
    arrive(PAPER);
    expect((await confirm(desk.id, TICKET_ID, PAPER, cookie)).status).toBe(200);

    const gone = await remove(desk.id, TICKET_ID, PAPER, cookie);
    expect([gone.status, gone.text, gone.headers.get("cache-control")]).toEqual([204, "", "no-store"]);
    expect(stored().files).toEqual([]);
    expect(sentOf("DELETE")[0]!.body).toEqual({ projectId: project.id, actingGuestId: tess.id });
  });

  it.each([
    ["files", {}],
    ["type", { ...paper, type: 7 }],
    ["uploadedByGuestId", { ...paper, uploadedByGuestId: "someone" }],
    ["fileId", { ...paper, fileId: "nope" }],
  ])("refuses a bad file declaration (%s) and calls nothing", async (_member, decl) => {
    const { desk, cookie } = await mine();
    expect(coded(await addFile(desk.id, TICKET_ID, cookie, decl))).toEqual([400, "validation_failed"]);
    expect(activities.requests).toHaveLength(0);
  });

  it("gives a new link for a declared file still pending (R-B4)", async () => {
    const { desk, cookie } = await world();
    await create(desk.id, cookie, { files: [paper] });
    stored().state = "done";
    const res = await renew(desk.id, TICKET_ID, PAPER, cookie);
    expect([res.status, res.json]).toEqual([200, { fileId: PAPER, url: "http://bucket.test/activities", fields: { key: `tasks/${PAPER}` }, expiresAt: "2026-12-23T10:01:00.000Z" }]);

    stored().openedMs -= 3_601_000;
    expect(coded(await renew(desk.id, TICKET_ID, PAPER, cookie))).toEqual([409, "upload_expired"]);
    expect(coded(await confirm(desk.id, TICKET_ID, PAPER, cookie))).toEqual([409, "upload_expired"]);
  });
});

describe("what a guest may not change (AC-5.6, AC-5.7)", () => {
  async function withFile(owner: "tess" | "ugo", state: "open" | "in_progress" | "done") {
    const w = await world();
    const file = fakeFile();
    const ticket = seedTicket({ projectId: w.project.id, ownerGuestId: w[owner].id, state, files: [file], byService: true });
    const before = JSON.stringify(ticket);
    const asks = writes(w.desk.id, ticket.id, file.id, w.cookie);
    return { ...w, ticket, asks, unchanged: () => expect(JSON.stringify(activities.tickets.get(ticket.id))).toBe(before) };
  }

  it("nothing of a ticket another guest owns: 403 `owner_only` on every write", async () => {
    const { asks, unchanged } = await withFile("ugo", "open");
    expect((await inTurn(asks)).map(coded)).toEqual(Array.from({ length: 5 }, () => [403, "owner_only"]));
    unchanged();
  });

  it.each(["in_progress", "done"] as const)("nothing of one's own ticket once it is %s", async (state) => {
    const { asks, unchanged } = await withFile("tess", state);
    const [edited, added, confirmed, renewed, removed] = (await inTurn(asks)).map(coded);
    expect([edited, added, confirmed, removed]).toEqual(Array.from({ length: 4 }, () => [409, "ticket_not_open"]));
    // A file that was not declared at creation has no new link, whatever the state.
    expect(renewed).toEqual([404, "file_not_found"]);
    unchanged();
  });

  it("a colleague's file stays", async () => {
    const w = await world();
    const file = fakeFile({ uploadedByGuest: false });
    seedTicket({ id: TICKET_ID, projectId: w.project.id, ownerGuestId: w.tess.id, files: [file] });
    expect(coded(await remove(w.desk.id, TICKET_ID, file.id, w.cookie))).toEqual([403, "not_uploader"]);
    expect(stored().files).toHaveLength(1);
  });

  it("a ticket of another desk's project is 404, as one that does not exist", async () => {
    const { desk, tess, cookie } = await world();
    const other = await seedDesk({ name: "Somebody else's" });
    const file = fakeFile();
    const foreign = seedTicket({ projectId: other.project.id, ownerGuestId: tess.id, files: [file] });
    const before = JSON.stringify(foreign);
    const theirs = await inTurn(writes(desk.id, foreign.id, file.id, cookie));
    const none = await inTurn(writes(desk.id, "no-such-ticket", file.id, cookie));
    expect(theirs.map(coded)).toEqual(Array.from({ length: 5 }, () => [404, "ticket_not_found"]));
    expect(theirs.map(body)).toEqual(none.map(body));
    expect(JSON.stringify(foreign)).toBe(before);
  });

  it.each(["a".repeat(65), "%00", "a.b", "%252E%252E", "a%2Fb"])("an id of the shape `%s` is 404 on every write and is not asked about", async (bad) => {
    const { desk, cookie } = await world();
    const byTicket = await inTurn(writes(desk.id, bad, "f", cookie));
    expect(byTicket.map(coded)).toEqual(Array.from({ length: 5 }, () => [404, "ticket_not_found"]));
    const byFile = await inTurn(writes(desk.id, "t", bad, cookie).slice(2));
    expect(byFile.map(coded)).toEqual(Array.from({ length: 3 }, () => [404, "file_not_found"]));
    expect(activities.requests).toHaveLength(0);
  });

  it("asks for itself only: whatever a request says of who is acting, the session decides", async () => {
    const { project, desk, tess, ugo, cookie } = await world();
    const file = fakeFile();
    seedTicket({ id: TICKET_ID, projectId: project.id, ownerGuestId: ugo.id, files: [file] });
    const claim = { actingGuestId: ugo.id, ownerGuestId: ugo.id, projectId: project.id };
    for (const [method, rest] of [["POST", `/${file.id}/confirm`], ["POST", `/${file.id}/upload`], ["DELETE", `/${file.id}`]] as const) {
      await portal(method, `${fileRoute(desk.id, TICKET_ID, rest)}?actingGuestId=${ugo.id}`, { cookie, body: claim });
    }
    expect(activities.requests.map((r) => r.body.actingGuestId)).toEqual([tess.id, tess.id, tess.id]);
    expect(stored().files).toHaveLength(1);
  });
});

describe("a closed or cancelled project takes no write (AC-5.10)", () => {
  it.each(["closed", "cancelled"] as const)("%s: 409 `project_not_open` without the state, and nothing is asked", async (state) => {
    const { project, desk, tess, cookie } = await world();
    const file = fakeFile();
    const ticket = seedTicket({ projectId: project.id, ownerGuestId: tess.id, files: [file] });
    await db.project.update({ where: { id: project.id }, data: { state } });

    const answers = await inTurn([() => create(desk.id, cookie), ...writes(desk.id, ticket.id, file.id, cookie)]);
    expect(answers.map(coded)).toEqual(Array.from({ length: 6 }, () => [409, "project_not_open"]));
    for (const answer of answers) {
      expect(answer.json).not.toHaveProperty("state");
      expect(answer.text).not.toContain(state);
    }
    expect(activities.requests).toHaveLength(0);
  });

  it("is refused before the body is looked at", async () => {
    const { project, desk, cookie } = await world();
    await db.project.update({ where: { id: project.id }, data: { state: "closed" } });
    expect(coded(await create(desk.id, cookie, { title: "" }))).toEqual([409, "project_not_open"]);
  });
});

describe("a write that fails says what it can promise (R-T7)", () => {
  async function eachWrite() {
    const w = await world();
    const file = fakeFile();
    seedTicket({ id: TICKET_ID, projectId: w.project.id, ownerGuestId: w.tess.id, files: [file] });
    return writes(w.desk.id, TICKET_ID, file.id, w.cookie);
  }
  const FIVE = [0, 1, 2, 3, 4];

  it.each(FIVE)("write %i without an answer is `tickets_unavailable` after one send", async (index) => {
    const ask = (await eachWrite())[index]!;
    activities.script.push({ lost: "hang", written: false });
    expect(coded(await ask())).toEqual([503, "tickets_unavailable"]);
    expect(activities.requests).toHaveLength(1);
  });

  it.each(FIVE)("write %i refused for its token is `desk_unconfigured`, and of storage `storage_unavailable`", async (index) => {
    const ask = (await eachWrite())[index]!;
    activities.script.push({ reply: { status: 401 } }, { reply: { status: 503, body: { code: "storage_unconfigured" } } });
    expect(coded(await ask())).toEqual([503, "desk_unconfigured"]);
    expect(coded(await ask())).toEqual([503, "storage_unavailable"]);
  });

  it.each([0, 1, 2, 3])("write %i answered in another shape is `tickets_unavailable`", async (index) => {
    const ask = (await eachWrite())[index]!;
    activities.script.push({ reply: { status: index === 1 ? 201 : 200, body: { surprise: true } } });
    expect(coded(await ask())).toEqual([503, "tickets_unavailable"]);
  });

  it.each([
    [409, "too_many_files", { max: 20 }],
    [409, "upload_missing", {}],
    [409, "image_in_use", {}],
  ] as const)("passes on %i %s", async (status, code, members) => {
    const [, add] = await eachWrite();
    activities.script.push({ reply: { status, body: { code, ...members } } });
    const res = await add!();
    expect([res.status, res.json.code]).toEqual([status, code]);
    expect(res.json).toMatchObject(members);
  });
});
