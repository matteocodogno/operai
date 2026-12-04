/**
 * A table whose rows start from the linked estimate's epics (`source: epics`, `days: COLUMN`): the macro-chapters of an
 * offer's functional scope, prefilled once and then the person's, like typed rows.
 */
import { describe, expect, it } from "bun:test";
import { checkAnswers, initialAnswers, sampleAnswers, type WizardContext } from "./answers";
import { parseTemplate } from "./syntax";
import vectors from "./vectors/answers.json";

const ctx = vectors.context as unknown as WizardContext;

const TEMPLATE = [
  "@@salutation S",
  "",
  "| **[PERIMETRO]** | **[NOTA]** |",
  "| **[STIMA]** | **[GG]** | **[TOT]** |",
  "",
  "@@table PERIMETRO",
  "label: Perimetro",
  "columns: PERIMETRO, NOTA",
  "source: epics",
  "",
  "@@table STIMA",
  "label: Stima",
  "columns: STIMA, GG",
  "source: epics",
  "days: GG",
  "",
  "@@field NOTA",
  "label: Nota",
  "",
  "@@field GG",
  "label: GG",
  "kind: number",
  "",
  "@@field TOT",
  "label: Totale",
  "kind: number",
  "compute: sum(GG)",
];

const parsed = (lines: string[]) => parseTemplate(lines.join("\n"));
const { ast, problems } = parsed(TEMPLATE);

const withEstimate = (estimate: Partial<NonNullable<WizardContext["estimate"]>> | null): WizardContext => ({
  ...ctx,
  estimate: estimate === null ? null : { ...ctx.estimate!, ...estimate },
});

describe("table source: parsing", () => {
  it("reads `source: epics` and `days:` on a table", () => {
    expect(problems.filter((problem) => problem.severity === "error" && problem.code !== "no_costs_section")).toEqual([]);
    expect(ast.tables.map(({ name, source, days }) => ({ name, source, days }))).toEqual([
      { name: "PERIMETRO", source: "epics", days: null },
      { name: "STIMA", source: "epics", days: "GG" },
    ]);
  });

  it("refuses an unknown source, `days:` without a source, on the key column, on an unknown or a non-number column", () => {
    const codes = (table: string[], extra: string[] = []) =>
      parsed(["@@salutation S", "", "| **[T]** | **[A]** | **[B]** |", "", "@@table T", "label: T", "columns: T, A, B", ...table, "", "@@field A", "label: A", "kind: number", "", "@@field B", "label: B", ...extra])
        .problems.map((problem) => `${problem.code}:${problem.name ?? ""}`);
    expect(codes(["source: phases"])).toContain("source_unknown:phases");
    expect(codes(["days: A"])).toContain("declaration_invalid:days");
    expect(codes(["source: epics", "days: T"])).toContain("declaration_invalid:days");
    expect(codes(["source: epics", "days: C"])).toContain("declaration_invalid:days");
    expect(codes(["source: epics", "days: B"])).toContain("declaration_invalid:days");
    expect(codes(["source: epics", "days: A"]).filter((code) => code.startsWith("declaration_invalid") || code.startsWith("source_unknown"))).toEqual([]);
  });
});

describe("table source: the rows a person starts from", () => {
  const epicDays = [
    { epic: "Login", manDaysTenths: 125 },
    { epic: "Report", manDaysTenths: 40 },
  ];

  it("one row per epic, the name in the key column and, with `days:`, the epic's man-days as a number answer", () => {
    const answers = initialAnswers(ast, withEstimate({ epics: ["Login", "Report"], epicDays }));
    expect(answers.tables.PERIMETRO).toEqual([
      { id: "epic1", cells: { PERIMETRO: "Login" } },
      { id: "epic2", cells: { PERIMETRO: "Report" } },
    ]);
    expect(answers.tables.STIMA).toEqual([
      { id: "epic1", cells: { STIMA: "Login", GG: "12.5" } },
      { id: "epic2", cells: { STIMA: "Report", GG: "4" } },
    ]);
    expect(checkAnswers(ast, answers)).toEqual([]);
  });

  it("no estimate: the tables start empty, as a table without a source", () => {
    const answers = initialAnswers(ast, withEstimate(null));
    expect(answers.tables).toEqual({ PERIMETRO: [], STIMA: [] });
  });

  it("an older crm-api without per-epic man-days: the epic names, and no man-days", () => {
    const { epicDays: _ignored, ...rest } = { ...ctx.estimate!, epics: ["Login", "Report"] };
    const answers = initialAnswers(ast, { ...ctx, estimate: rest });
    expect(answers.tables.STIMA).toEqual([
      { id: "epic1", cells: { STIMA: "Login" } },
      { id: "epic2", cells: { STIMA: "Report" } },
    ]);
  });

  it("drops characters a typed answer may not hold, skips a name left blank and keeps at most 50 rows", () => {
    const many = Array.from({ length: 60 }, (_, index) => ({ epic: `E${index + 1}`, manDaysTenths: 10 }));
    const answers = initialAnswers(ast, withEstimate({ epicDays: [{ epic: "A⟦b⟧⟪c⟫", manDaysTenths: 10 }, { epic: "⟦⟧", manDaysTenths: 10 }, ...many] }));
    const rows = answers.tables.PERIMETRO!;
    expect(rows).toHaveLength(50);
    expect(rows[0]!.cells.PERIMETRO).toBe("Abc");
    expect(rows[1]!.cells.PERIMETRO).toBe("E1");
    expect(checkAnswers(ast, answers)).toEqual([]);
  });

  it("a table without a source still starts empty", () => {
    const plain = parsed(TEMPLATE.filter((line) => line !== "source: epics" && line !== "days: GG")).ast;
    expect(initialAnswers(plain, withEstimate({ epicDays })).tables).toEqual({ PERIMETRO: [], STIMA: [] });
  });

  it("the sample answers keep the estimate's rows instead of inventing two", () => {
    const sample = sampleAnswers(ast, "it");
    expect(sample.tables.PERIMETRO!.map((row) => row.cells.PERIMETRO)).toEqual(["Epic di esempio"]);
    expect(sample.tables.STIMA).toEqual([{ id: "epic1", cells: { STIMA: "Epic di esempio", GG: "40" } }]);
  });
});
