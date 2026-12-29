/**
 * The closed description schema of the desk-ticket routes (specs/20261221-service-desk-portal T4, R-B5): what a
 * guest or an application sends is accepted only in the shape the library's editor writes, because every
 * colleague who opens the ticket draws it.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { DescriptionSchema, MAX_DESCRIPTION_BYTES, textToDoc } from "./description";
import { EditorDocSchema } from "./editorDoc";

/** Written by the real editor: `operai-ui/src/rich-text/editorDoc.fixture.test.tsx` fails when it no longer is. */
const fixture = JSON.parse(readFileSync(new URL("./fixtures/editorDoc.json", import.meta.url), "utf8")) as unknown;

const FILE_ID = "3f8a1c52-9d4e-4b7a-8e21-6c0f5a9b2d17";

const doc = (...content: unknown[]) => ({ type: "doc", content });
const text = (value: string, ...marks: string[]) =>
  marks.length ? { type: "text", text: value, marks: marks.map((type) => ({ type })) } : { type: "text", text: value };
const paragraph = (...content: unknown[]) => (content.length ? { type: "paragraph", content } : { type: "paragraph" });
const item = (...content: unknown[]) => ({ type: "listItem", content });
const image = (attrs: Record<string, unknown> = { fileId: FILE_ID, alt: null }) => ({ type: "image", attrs });

const accepts = (value: unknown) => {
  const result = EditorDocSchema.safeParse(value);
  expect(result.error?.issues ?? []).toEqual([]);
};
const refuses = (value: unknown) => expect(EditorDocSchema.safeParse(value).success).toBe(false);

describe("what the editor writes is accepted", () => {
  it("accepts the document the real editor made with every node and mark, unchanged", () => {
    const result = EditorDocSchema.safeParse(fixture);
    expect(result.error?.issues ?? []).toEqual([]);
    expect(result.data as unknown).toEqual(fixture);
  });

  it("the fixture holds every node and mark of the schema", () => {
    const seen = new Set<string>();
    const walk = (node: { type?: string; content?: unknown[]; marks?: { type: string }[] }) => {
      seen.add(node.type!);
      node.marks?.forEach((mark) => seen.add(`mark:${mark.type}`));
      (node.content as (typeof node)[] | undefined)?.forEach(walk);
    };
    walk(fixture as never);
    expect([...seen].sort()).toEqual(
      [
        ...["doc", "paragraph", "heading", "bulletList", "orderedList", "taskList", "listItem", "taskItem"],
        ...["blockquote", "codeBlock", "horizontalRule", "image", "hardBreak", "text"],
        ...["mark:bold", "mark:italic", "mark:strike", "mark:code"],
      ].sort(),
    );
  });

  it.each(["", "one line", "two\r\n\nlines\tand a tab\r", "backslash \\n and <b>not html</b>"])(
    "accepts plain text turned into a document: %j",
    (value) => accepts(textToDoc(value)),
  );

  it("accepts an emoji, and a list nested as deep as the depth limit lets the editor go", () => {
    accepts(doc(paragraph(text("done 🎉"))));
    let list: unknown = { type: "bulletList", content: [item(paragraph(text("deepest")))] };
    for (let level = 0; level < 6; level++) list = { type: "bulletList", content: [item(paragraph(text("x")), list)] };
    accepts(doc(list));
  });
});

describe("a shape the editor never writes is refused", () => {
  const cases: [string, unknown][] = [
    ["a text that is an object", doc(paragraph({ type: "text", text: { toString: "x" } }))],
    ["a text that is a number", doc(paragraph({ type: "text", text: 7 }))],
    ["an empty text", doc(paragraph(text("")))],
    ["a text node without text", doc(paragraph({ type: "text" }))],
    ["a content that is not a list", doc({ type: "paragraph", content: "hello" })],
    ["a content that is an object", doc({ type: "bulletList", content: { 0: item(paragraph()) } })],
    ["a root content that is not a list", { type: "doc", content: {} }],
    ["a root that is not a doc", paragraph()],
    ["a root that is a list", [paragraph()]],
    ["a document without content", { type: "doc" }],
    ["a document with no block", doc()],
    ["a child that is null", doc(null)],
    ["a child that is a string", doc("hello")],
    ["a child that is a list", doc([paragraph()])],
    ["a child without a type", doc({ content: [] })],
    ["a doc inside a doc", doc(doc(paragraph()))],
    ["an unknown node", doc({ type: "iframe", attrs: { src: "https://evil.example" } })],
    ["a node named like an object member", doc({ type: "toString" })],
    ["a node named __proto__", doc({ type: "__proto__" })],
    ["a type that is a list", doc({ type: ["paragraph"] })],
    ["an unknown mark", doc(paragraph({ type: "text", text: "x", marks: [{ type: "link" }] }))],
    ["a mark with attributes", doc(paragraph({ type: "text", text: "x", marks: [{ type: "bold", attrs: {} }] }))],
    ["a mark that is a string", doc(paragraph({ type: "text", text: "x", marks: ["bold"] }))],
    ["marks that are not a list", doc(paragraph({ type: "text", text: "x", marks: { type: "bold" } }))],
    ["the same mark twice", doc(paragraph(text("x", "bold", "bold")))],
    ["marks on a block", doc({ type: "paragraph", marks: [{ type: "bold" }] })],
    ["a marked text in a code block", doc({ type: "codeBlock", attrs: { language: null }, content: [text("x", "bold")] })],
    ["a line break in a code block", doc({ type: "codeBlock", attrs: { language: null }, content: [{ type: "hardBreak" }] })],
    ["a text straight in the document", doc(text("x"))],
    ["a paragraph inside a paragraph", doc(paragraph(paragraph()))],
    ["an image inside a paragraph", doc(paragraph(image()))],
    ["a list with no item", doc({ type: "bulletList", content: [] })],
    ["a list without content", doc({ type: "taskList" })],
    ["a paragraph straight in a list", doc({ type: "bulletList", content: [paragraph()] })],
    ["a list item in a task list", doc({ type: "taskList", content: [item(paragraph())] })],
    ["a list item straight in the document", doc(item(paragraph()))],
    ["a list item with no paragraph", doc({ type: "bulletList", content: [item()] })],
    ["a list item that does not start with a paragraph", doc({ type: "bulletList", content: [item({ type: "horizontalRule" })] })],
    ["an empty quote", doc({ type: "blockquote", content: [] })],
    ["a heading of another level", doc({ type: "heading", attrs: { level: 1 } })],
    ["a heading without attributes", doc({ type: "heading" })],
    ["a missing attribute", doc({ type: "orderedList", attrs: { start: 1 }, content: [item(paragraph())] })],
    ["a start that is a text", doc({ type: "orderedList", attrs: { start: "1", type: null }, content: [item(paragraph())] })],
    ["a start that is not whole", doc({ type: "orderedList", attrs: { start: 1.5, type: null }, content: [item(paragraph())] })],
    ["a list type that is a number", doc({ type: "orderedList", attrs: { start: 1, type: 1 }, content: [item(paragraph())] })],
    ["a checked that is a text", doc({ type: "taskList", content: [{ type: "taskItem", attrs: { checked: "true" }, content: [paragraph()] }] })],
    ["a language that is an object", doc({ type: "codeBlock", attrs: { language: {} } })],
    ["an image by URL", doc(image({ src: "https://evil.example/x.png", fileId: FILE_ID, alt: null }))],
    ["an image whose id is not a UUID", doc(image({ fileId: "local:1-shot.png", alt: null }))],
    ["an image without an id", doc(image({ fileId: null, alt: null }))],
    ["an alt that is an object", doc(image({ fileId: FILE_ID, alt: {} }))],
    ["an image with content", doc({ ...image(), content: [] })],
    ["a rule with content", doc({ type: "horizontalRule", content: [] })],
    ["a line break with attributes", doc(paragraph({ type: "hardBreak", attrs: {} }))],
    ["attributes on a paragraph", doc({ type: "paragraph", attrs: { style: "x" } })],
    ["attributes on the document", { ...doc(paragraph()), attrs: {} }],
    ["attributes that are a list", doc({ type: "heading", attrs: [3] })],
    ["an unknown attribute", doc({ type: "heading", attrs: { level: 3, onclick: "x" } })],
    ["an unknown member on the document", { ...doc(paragraph()), version: 1 }],
    ["an unknown member on a node", doc({ type: "paragraph", html: "<img>" })],
    ["an unknown member on a text", doc(paragraph({ type: "text", text: "x", href: "y" }))],
    ["a member named __proto__", JSON.parse('{"type":"doc","content":[{"type":"paragraph","__proto__":{}}]}')],
    ["half of a surrogate pair in a text", doc(paragraph(text("cut \ud83c")))],
    ["half of a surrogate pair in an attribute", doc(image({ fileId: FILE_ID, alt: "\udf89" }))],
  ];

  it.each(cases)("refuses %s", (_name, value) => refuses(value));

  it("says where, and never repeats what was sent", () => {
    const result = EditorDocSchema.safeParse(
      doc(paragraph(), { type: "secretNode" }, paragraph({ type: "text", text: "x", secretMember: "secretValue" })),
    );
    expect(result.error!.issues.length).toBeGreaterThan(0);
    expect(result.error!.issues[0]!.path).toEqual(["content", 1]);
    expect(JSON.stringify(result.error!.issues)).not.toContain("secret");
  });
});

describe("the checks of every description still apply", () => {
  const sized = (bytes: number) => {
    const empty = JSON.stringify(doc(paragraph(text("x")))).length - 1;
    return doc(paragraph(text("a".repeat(bytes - empty))));
  };

  it("size: the limit passes, one byte more does not", () => {
    accepts(sized(MAX_DESCRIPTION_BYTES));
    refuses(sized(MAX_DESCRIPTION_BYTES + 1));
  });

  it("NUL", () => refuses(doc(paragraph(text("a\u0000b")))));

  it("depth: a well-formed document nested too deeply is refused", () => {
    let quote: unknown = paragraph(text("x"));
    for (let level = 0; level < 25; level++) quote = { type: "blockquote", content: [quote] };
    expect(DescriptionSchema.safeParse(doc(quote)).success).toBe(false);
    refuses(doc(quote));
  });

  it("a body nested thousands deep is refused, not thrown", () => {
    let quote: unknown = paragraph();
    for (let level = 0; level < 20_000; level++) quote = { type: "blockquote", content: [quote] };
    expect(() => EditorDocSchema.safeParse(doc(quote))).not.toThrow();
    refuses(doc(quote));
  });
});
