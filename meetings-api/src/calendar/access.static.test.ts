/**
 * Static guards on the delegated credential (specs/20261126-meeting-scheduling T7; ADR 20261126-calendar-events-are-made-as-the-caller-...,
 * decisions 2 and 3; plan R3). They read the source tree, not behaviour: they fail the day someone adds a second way to sign as a
 * user, to name a subject, or to address a calendar other than `primary`.
 *
 *   A. Only `access.ts` imports `googleCalendar.ts` (the one exception is that adapter's own contract test, which never reaches Google).
 *   B. Only the calendar adapter builds a delegated `JWT` from `google-auth-library`; the AI service account's own client
 *      (`lib/google/auth.ts`, Speech/Vertex, a different key) is the one other `JWT` user and may never name a `subject`.
 *      No other Google SDK is imported anywhere.
 *   C. No production source builds a calendar id other than `primary` (nor lists calendars).
 *   D. Whom to impersonate: `forCaller` is for tests only; a `forOrganiser(...)` argument is always `<row>.organiserEmail` and never
 *      a request-shaped value; only the JWT middleware sets the request's `email`; the access object and the provider are built
 *      only in `access.ts`; the calendar secret is read only by `env.ts` and `access.ts`.
 *
 * Each rule is a pure function over source text, run on the real tree and on snippets that break it, so a rule that silently
 * stopped matching would fail its own self-test.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import ts from "typescript";

const SRC = join(import.meta.dir, "..");

// ─── The tree ────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Source {
  /** Relative to `src/`, with `/` separators. */
  readonly path: string;
  /** Source text with comments removed (a comment may name anything). */
  readonly code: string;
}

/**
 * Drops block and line comments, reading left to right so that a `/*` inside a line comment, or a `//` inside a string, is not
 * mistaken for the start of one. Strings and template literals are kept as written (their text is what the rules read).
 */
export function stripComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i] as string;
    const next = text[i + 1];
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch) j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function readTree(): Source[] {
  return (readdirSync(SRC, { recursive: true }) as string[])
    .map((p) => p.split(sep).join("/"))
    .filter((p) => p.endsWith(".ts") && !p.endsWith(".d.ts") && !p.startsWith("lib/generated/"))
    .filter((p) => p !== "calendar/access.static.test.ts")
    .sort()
    .map((path) => ({ path, code: stripComments(readFileSync(join(SRC, path), "utf8")) }));
}

const isTest = (p: string): boolean => p.endsWith(".test.ts") || p.startsWith("test-support/");
const isRouteModule = (p: string): boolean => p.endsWith(".routes.ts") || p.includes("/routes/");

// ─── Rule A and B: imports ───────────────────────────────────────────────────────────────────────────────────────────

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["'`]([^"'`]+)["'`]/g;

export const specifiersOf = (code: string): string[] => [...code.matchAll(SPECIFIER)].map((m) => m[1] as string);

export const importsGoogleCalendar = (code: string): boolean => specifiersOf(code).some((s) => /(^|\/)googleCalendar(\.ts)?$/.test(s));

/** `JWT` (or the whole library) taken from `google-auth-library`, in any import form, value or type. */
export function importsJwtSigner(code: string): boolean {
  if (!specifiersOf(code).some((s) => s === "google-auth-library" || s.startsWith("google-auth-library/"))) return false;
  const named = [...code.matchAll(/\bimport\s+(?:type\s+)?([^;]*?)\s+from\s*["'`]google-auth-library(?:\/[^"'`]*)?["'`]/g)];
  // `require(...)`, a dynamic `import(...)` and a side-effect import have no clause to inspect: treat them as the signer.
  if (named.length === 0) return true;
  return named.some((m) => /\bJWT\b/.test(m[1] as string) || /\*/.test(m[1] as string) || !/^(type\s+)?\{/.test((m[1] as string).trim()));
}

export const importsOtherGoogleSdk = (code: string): boolean =>
  specifiersOf(code).some((s) => s === "googleapis" || s.startsWith("googleapis/") || s.startsWith("@googleapis/"));

// ─── Rule C: calendar ids ────────────────────────────────────────────────────────────────────────────────────────────

/** A path into `calendars/<something that is not primary>`, a `calendarList`, or a `calendarId` bound to a literal other than primary. */
export function buildsOtherCalendarId(code: string): string[] {
  const found: string[] = [];
  for (const m of code.matchAll(/calendars\/(?!primary(?:[\/`"'?]|$))[^\s]{0,20}/g)) found.push(m[0]);
  for (const m of code.matchAll(/calendarList\b[^\n]{0,20}/g)) found.push(m[0]);
  for (const m of code.matchAll(/\bcalendarId\s*[:=]\s*(["'`])((?:(?!\1).)*)\1/g)) if (m[2] !== "primary") found.push(m[0]);
  for (const m of code.matchAll(/\bcalendarId\s*[:=]\s*(?!["'`])(?!string\b)(?!"primary")[A-Za-z_$][\w$.]*/g)) found.push(m[0]);
  return found;
}

// ─── Rule D: whom to impersonate ─────────────────────────────────────────────────────────────────────────────────────

/** The balanced argument text of every `<name>(` call in `code`. */
export function callArguments(code: string, name: string): string[] {
  const out: string[] = [];
  const open = new RegExp(`(?:\\.|\\b)${name}\\s*\\(`, "g");
  for (const m of code.matchAll(open)) {
    let depth = 1;
    let i = (m.index as number) + m[0].length;
    const start = i;
    for (; i < code.length && depth > 0; i++) {
      const ch = code[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
    }
    out.push(code.slice(start, i - 1).trim());
  }
  return out;
}

const REQUEST_SHAPED = /body|query|input|payload|param|valid|req|json|form|header/i;

/** Why a `forOrganiser(...)` argument is not a stored organiser email, or `null` when it is. */
export function organiserArgumentProblem(arg: string): string | null {
  const m = /^([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*?)\??\.organiserEmail$/.exec(arg.replace(/\s+/g, ""));
  if (!m) return `argument \`${arg}\` is not \`<row>.organiserEmail\``;
  if (REQUEST_SHAPED.test(m[1] as string)) return `\`${m[1]}\` looks like request input`;
  return null;
}

export function impersonationViolations(path: string, code: string): string[] {
  const out: string[] = [];
  if (path !== "calendar/access.ts") {
    if (/\.forCaller\s*\(/.test(code)) out.push("calls forCaller (tests only; production code uses forRequest(c))");
    for (const arg of callArguments(code, "forOrganiser")) {
      const why = organiserArgumentProblem(arg);
      if (why) out.push(`forOrganiser: ${why}`);
    }
    if (/\b(createCalendarAccess|buildCalendarClient|setCalendarAccessForTests)\b/.test(code)) out.push("builds or replaces the calendar access outside access.ts");
    if (/\bMEETINGS_CALENDAR_SA_KEY\b/.test(code) && path !== "lib/env.ts") out.push("reads the calendar service account secret");
  }
  if (path !== "auth/jwt.middleware.ts" && /\.set\(\s*["'`]email["'`]/.test(code)) out.push("sets the request's verified `email`");
  return out;
}

// ─── The real tree ───────────────────────────────────────────────────────────────────────────────────────────────────

const ALLOWED_GOOGLE_CALENDAR_IMPORTERS = ["calendar/access.ts", "calendar/googleCalendar.contract.test.ts"];
const ALLOWED_JWT_USERS = ["calendar/googleCalendar.ts", "lib/google/auth.ts"];

const tree = readTree();
const production = tree.filter((s) => !isTest(s.path));

describe("the delegated credential is built in one place", () => {
  test("the tree was read (a rule over zero files proves nothing)", () => {
    expect(tree.length).toBeGreaterThan(100);
    expect(production.length).toBeGreaterThan(50);
    for (const p of [...ALLOWED_GOOGLE_CALENDAR_IMPORTERS, ...ALLOWED_JWT_USERS, "calendar/access.ts", "auth/jwt.middleware.ts", "lib/env.ts"]) {
      expect(existsSync(join(SRC, p))).toBe(true);
    }
  });

  test("the comment stripper loses no import (checked against the TypeScript parser, file by file)", () => {
    const missed: string[] = [];
    for (const s of tree) {
      const source = ts.createSourceFile(s.path, readFileSync(join(SRC, s.path), "utf8"), ts.ScriptTarget.Latest, true);
      const real: string[] = [];
      const visit = (node: ts.Node): void => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) real.push(node.moduleSpecifier.text);
        if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0] as ts.Expression)) {
          if (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require")) {
            real.push((node.arguments[0] as ts.StringLiteralLike).text);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      const seen = new Set(specifiersOf(s.code));
      for (const spec of real) if (!seen.has(spec)) missed.push(`${s.path}: ${spec}`);
    }
    expect(missed).toEqual([]);
  });

  test("A: only access.ts imports googleCalendar.ts", () => {
    const importers = tree.filter((s) => importsGoogleCalendar(s.code)).map((s) => s.path);
    expect(importers.filter((p) => !ALLOWED_GOOGLE_CALENDAR_IMPORTERS.includes(p))).toEqual([]);
    expect(importers).toContain("calendar/access.ts");
  });

  test("A: every production file that touches the Google client's type goes through access.ts", () => {
    // `CalendarClient` the interface is shared; the only production value built from it is the access object.
    const constructors = production.filter((s) => /\bcreateGoogleCalendar\b/.test(s.code)).map((s) => s.path);
    expect(constructors.sort()).toEqual(["calendar/access.ts", "calendar/googleCalendar.ts"]);
  });

  test("B: only the calendar adapter (and the AI account's own client) uses google-auth-library's JWT", () => {
    const users = tree.filter((s) => importsJwtSigner(s.code)).map((s) => s.path);
    expect(users.filter((p) => !ALLOWED_JWT_USERS.includes(p))).toEqual([]);
    expect(users).toContain("calendar/googleCalendar.ts");
  });

  test("B: the AI service account's client never names a subject (it is not a delegation)", () => {
    const ai = tree.find((s) => s.path === "lib/google/auth.ts");
    expect(ai?.code).toBeDefined();
    expect(/\bsubject\b/.test(ai?.code ?? "")).toBe(false);
  });

  test("B: no other Google SDK is imported anywhere", () => {
    expect(tree.filter((s) => importsOtherGoogleSdk(s.code)).map((s) => s.path)).toEqual([]);
  });

  test("C: no production source builds a calendar id other than primary", () => {
    const found = production.flatMap((s) => buildsOtherCalendarId(s.code).map((hit) => `${s.path}: ${hit}`));
    expect(found).toEqual([]);
    // and the adapter really does address `calendars/primary`, so the rule is not vacuous
    expect(production.find((s) => s.path === "calendar/googleCalendar.ts")?.code).toContain("/calendars/primary/events");
  });

  test("D: no production source names a subject except through forRequest / forOrganiser(<row>.organiserEmail)", () => {
    const found = production.flatMap((s) => impersonationViolations(s.path, s.code).map((v) => `${s.path}: ${v}`));
    expect(found).toEqual([]);
  });

  test("D: no route module reads an address to impersonate from a body or a query", () => {
    const routes = production.filter((s) => isRouteModule(s.path));
    expect(routes.length).toBeGreaterThan(0);
    const found: string[] = [];
    for (const s of routes) {
      // The session factories take no address from a route: forRequest(c) reads the middleware's, forOrganiser(<row>.organiserEmail).
      for (const arg of callArguments(s.code, "forRequest")) if (arg !== "c" && arg !== "ctx") found.push(`${s.path}: forRequest(${arg})`);
      for (const arg of callArguments(s.code, "forOrganiser")) {
        const why = organiserArgumentProblem(arg);
        if (why) found.push(`${s.path}: ${why}`);
      }
      // A request-shaped value bound to a subject-like name.
      for (const m of s.code.matchAll(/\b(?:subject|impersonat\w*|actAs|organiserEmail)\s*[:=]\s*[^;\n]*\b(?:c\.req\.(?:valid|json|query|param)|body|query)\b[^;\n]*/g)) found.push(`${s.path}: ${m[0].trim()}`);
    }
    expect(found).toEqual([]);
  });

  test("D: the calendar secret is read only by env.ts and access.ts", () => {
    const readers = tree.filter((s) => /\bMEETINGS_CALENDAR_SA_KEY\b/.test(s.code) && !isTest(s.path)).map((s) => s.path);
    expect(readers.sort()).toEqual(["calendar/access.ts", "lib/env.ts"]);
  });
});

// ─── The rules catch what they are for ───────────────────────────────────────────────────────────────────────────────

const code = (text: string) => stripComments(text);

describe("the rules fail on the shapes they exist to forbid", () => {
  test("A: any way to import the adapter", () => {
    for (const bad of [
      `import { createGoogleCalendar } from "./googleCalendar";`,
      `import { createGoogleCalendar } from "../calendar/googleCalendar";`,
      `import * as g from "../calendar/googleCalendar.ts";`,
      `const g = await import("./googleCalendar");`,
      `const g = require("../calendar/googleCalendar");`,
      `export { Lru } from "./googleCalendar";`,
    ]) expect(importsGoogleCalendar(code(bad))).toBe(true);
    for (const fine of [`import { x } from "./googleCalendar.contract";`, `import { CalendarError } from "./calendarClient";`, `// import "./googleCalendar"`]) {
      expect(importsGoogleCalendar(code(fine))).toBe(false);
    }
  });

  test("B: any way to reach the JWT signer", () => {
    for (const bad of [
      `import { JWT } from "google-auth-library";`,
      `import { JWT, gaxios } from "google-auth-library";`,
      `import type { JWT } from "google-auth-library";`,
      `import * as lib from "google-auth-library";`,
      `import lib from "google-auth-library";`,
      `const { JWT } = require("google-auth-library");`,
      `const lib = await import("google-auth-library");`,
    ]) expect(importsJwtSigner(code(bad))).toBe(true);
    for (const fine of [`import type { AuthClient } from "google-auth-library";`, `import { GoogleAuth } from "google-auth-library";`, `import { x } from "other";`]) {
      expect(importsJwtSigner(code(fine))).toBe(false);
    }
    expect(importsOtherGoogleSdk(code(`import { google } from "googleapis";`))).toBe(true);
    expect(importsOtherGoogleSdk(code(`import { calendar } from "@googleapis/calendar";`))).toBe(true);
  });

  test("C: any calendar id that is not primary", () => {
    for (const bad of [
      "const p = `/calendars/${id}/events`;",
      `const p = "/calendars/colleague@welld.ch/events";`,
      `const calendarId = "colleague@welld.ch";`,
      `const x = { calendarId: someEmail };`,
      `const x = { calendarId: 'abc' };`,
      `fetch(base + "/users/me/calendarList");`,
    ]) expect(buildsOtherCalendarId(code(bad)).length).toBeGreaterThan(0);
    for (const fine of [
      "const p = `/calendars/primary/events/${id}`;",
      `const p = "/calendars/primary/events";`,
      `const x = { calendarId: "primary" as const };`,
      `readonly calendarId: "primary";`,
      `const busyOf = (calendarId: string) => 1;`,
    ]) expect(buildsOtherCalendarId(code(fine))).toEqual([]);
  });

  test("D: a subject from anywhere but the verified JWT or a stored row", () => {
    const bad: [string, string][] = [
      [`const s = access.forCaller({ userId, email: body.email });`, "forCaller"],
      [`access.forOrganiser(body.email)`, "forOrganiser"],
      [`access.forOrganiser(c.req.query("as"))`, "forOrganiser"],
      [`access.forOrganiser(input.organiserEmail)`, "request input"],
      [`access.forOrganiser(c.req.valid("json").organiserEmail)`, "forOrganiser"],
      [`access.forOrganiser(payload.organiserEmail)`, "request input"],
      [`access.forOrganiser(row.organiserEmail.toUpperCase())`, "forOrganiser"],
      [`access.forOrganiser(\`\${row.organiserEmail}\`)`, "forOrganiser"],
      [`c.set("email", body.email);`, "sets the request's verified"],
      [`const a = createCalendarAccess({ client });`, "outside access.ts"],
      [`const a = buildCalendarClient(cfg);`, "outside access.ts"],
      [`const key = process.env.MEETINGS_CALENDAR_SA_KEY;`, "secret"],
    ];
    for (const [snippet, expected] of bad) {
      const hits = impersonationViolations("calendar/routes/evil.routes.ts", code(snippet));
      expect([snippet, hits.length > 0]).toEqual([snippet, true]);
      expect(hits.join("|")).toContain(expected);
    }
    for (const fine of [
      `access.forOrganiser(event.organiserEmail)`,
      `access.forOrganiser(channel?.organiserEmail)`,
      `access.forOrganiser(row.calendarEvent.organiserEmail)`,
      `const s = access.forRequest(c);`,
    ]) expect(impersonationViolations("jobs/handlers/x.ts", code(fine))).toEqual([]);
    // the JWT middleware is the one place that sets it; access.ts is the one place that builds the access
    expect(impersonationViolations("auth/jwt.middleware.ts", code(`c.set("email", email);`))).toEqual([]);
    expect(impersonationViolations("calendar/access.ts", code(`const a = createCalendarAccess({ client });`))).toEqual([]);
  });

  test("callArguments reads nested calls and several calls", () => {
    expect(callArguments(code(`a.forOrganiser(f(x, (y)))\nb.forOrganiser(z.organiserEmail)`), "forOrganiser")).toEqual(["f(x, (y))", "z.organiserEmail"]);
  });
});
