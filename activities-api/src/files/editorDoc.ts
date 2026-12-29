/**
 * The closed description schema of the desk-ticket routes (specs/20261221-service-desk-portal, plan § "The closed
 * description schema", R-B5). A guest or an application writes a description that every colleague who opens the
 * ticket draws, and the reader trusts its shape (a `text` that is an object, or a `content` that is not a list,
 * throws while it draws). So those routes accept only what the library's editor writes (`@operai/ui`
 * `RichTextEditor`), on top of every check of `DescriptionSchema`. The user routes keep `DescriptionSchema` alone.
 *
 * `fixtures/editorDoc.json` is that editor's own output; `operai-ui`'s `editorDoc.fixture.test.tsx` fails when it
 * no longer is, so an editor that gains a node, a mark or an attribute is added here first.
 */

import { z } from "@hono/zod-openapi";
import { DescriptionSchema } from "./description";

/**
 * Nodes inside nodes at most. Only a guard for this walk's own recursion: each level costs two of
 * `DescriptionSchema`'s depth, whose lower limit is the one that decides.
 */
const MAX_LEVELS = 40;

type Members = Record<string, unknown>;

type Content = {
  of: ReadonlySet<string>;
  min: number;
  /** What the first child must be. */
  first?: string;
  /** The children may carry marks. */
  marks?: boolean;
};

type NodeRule = {
  /** Every attribute the node carries, each with what its value may be. Absent: the node has no `attrs`. */
  attrs?: Record<string, (value: unknown) => boolean>;
  /** Absent: the node has no `content`. */
  content?: Content;
  text?: boolean;
};

const BLOCKS: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "codeBlock",
  "horizontalRule",
  "image",
]);
const MARKS: ReadonlySet<string> = new Set(["bold", "italic", "strike", "code"]);

/** A string Postgres can store: no half of a surrogate pair (NUL is `DescriptionSchema`'s check). */
const isText = (value: unknown): value is string => typeof value === "string" && value.isWellFormed();
const isTextOrNull = (value: unknown) => value === null || isText(value);
const isFileId = (value: unknown) => z.uuid().safeParse(value).success;

const inline: Content = { of: new Set(["text", "hardBreak"]), min: 0, marks: true };
const blocks: Content = { of: BLOCKS, min: 1 };
const itemBody: Content = { of: BLOCKS, min: 1, first: "paragraph" };
const listOf = (item: string): Content => ({ of: new Set([item]), min: 1 });

/** A `Map`, so that a type such as `toString` or `__proto__` is unknown like any other. */
const NODES: ReadonlyMap<string, NodeRule> = new Map<string, NodeRule>([
  ["doc", { content: blocks }],
  ["paragraph", { content: inline }],
  ["heading", { attrs: { level: (value) => value === 3 }, content: inline }],
  ["bulletList", { content: listOf("listItem") }],
  ["orderedList", { attrs: { start: (value) => value === null || Number.isInteger(value), type: isTextOrNull }, content: listOf("listItem") }],
  ["taskList", { content: listOf("taskItem") }],
  ["listItem", { content: itemBody }],
  ["taskItem", { attrs: { checked: (value) => typeof value === "boolean" }, content: itemBody }],
  ["blockquote", { content: blocks }],
  ["codeBlock", { attrs: { language: isTextOrNull }, content: { of: new Set(["text"]), min: 0 } }],
  ["horizontalRule", {}],
  ["image", { attrs: { fileId: isFileId, alt: isTextOrNull } }],
  ["hardBreak", {}],
  ["text", { text: true }],
]);

/** What is wrong and where. Neither ever repeats anything that was sent. */
type Fault = { message: string; path: (string | number)[] };

const isObject = (value: unknown): value is Members => typeof value === "object" && value !== null && !Array.isArray(value);
const onlyMembers = (object: Members, allowed: readonly string[]) => Object.keys(object).every((key) => allowed.includes(key));

function marksFault(marks: unknown, path: Fault["path"]): Fault | null {
  if (!Array.isArray(marks)) return { message: "marks must be a list", path };
  const seen = new Set<string>();
  for (const [index, mark] of marks.entries()) {
    const known = isObject(mark) && onlyMembers(mark, ["type"]) && typeof mark["type"] === "string" && MARKS.has(mark["type"]);
    // Twice the same mark is never written, and thousands of them would nest as deep when the text is drawn.
    if (!known || seen.has(mark["type"] as string)) return { message: "is not a mark the editor writes", path: [...path, index] };
    seen.add(mark["type"] as string);
  }
  return null;
}

/** The first thing in `node` the editor would not write, or null. `of` is what may stand in this place. */
function nodeFault(node: unknown, of: ReadonlySet<string>, marked: boolean, path: Fault["path"], level: number): Fault | null {
  if (level > MAX_LEVELS) return { message: "is nested too deeply", path: [] };
  const fault = (message: string, ...more: (string | number)[]): Fault => ({ message, path: [...path, ...more] });
  if (!isObject(node)) return fault("is not a node");
  const type = node["type"];
  const rule = typeof type === "string" && of.has(type) ? NODES.get(type) : undefined;
  if (!rule) return fault("is not a node the editor writes here");

  const members = ["type", ...(rule.attrs ? ["attrs"] : []), ...(rule.content ? ["content"] : []), ...(rule.text ? ["text"] : [])];
  if (marked) members.push("marks");
  if (!onlyMembers(node, members)) return fault("has a member the editor does not write");

  if (rule.attrs) {
    const attrs = node["attrs"];
    const names = Object.keys(rule.attrs);
    if (!isObject(attrs) || !onlyMembers(attrs, names)) return fault("has attributes the editor does not write", "attrs");
    for (const [name, allows] of Object.entries(rule.attrs)) {
      if (!Object.hasOwn(attrs, name) || !allows(attrs[name])) return fault("is missing or not allowed", "attrs", name);
    }
  }
  if (rule.text && (!isText(node["text"]) || node["text"] === "")) return fault("must be a text that is not empty", "text");
  if (node["marks"] !== undefined) {
    const found = marksFault(node["marks"], [...path, "marks"]);
    if (found) return found;
  }
  if (rule.content) {
    const content = node["content"] === undefined ? [] : node["content"];
    const { of: children, min, first, marks = false } = rule.content;
    if (!Array.isArray(content)) return fault("must be a list", "content");
    if (content.length < min) return fault("must not be empty", "content");
    for (const [index, child] of content.entries()) {
      const allowed = index === 0 && first ? new Set([first]) : children;
      const found = nodeFault(child, allowed, marks, [...path, "content", index], level + 1);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The shape first, the checks of every description (size, NUL, depth) second: those serialise the whole
 * document, which a body nested thousands deep does not survive, and this walk stops at MAX_LEVELS.
 */
export const EditorDocSchema = z
  .unknown()
  .superRefine((value, ctx) => {
    const found = nodeFault(value, new Set(["doc"]), false, [], 0);
    if (found) ctx.addIssue({ code: "custom", message: found.message, path: found.path });
  })
  .pipe(DescriptionSchema)
  .openapi({ type: "object", description: "A description as the editor writes it: a closed set of nodes, marks and attributes" });
