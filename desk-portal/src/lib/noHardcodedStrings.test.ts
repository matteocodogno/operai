/**
 * No hardcoded user-facing strings anywhere in `src/` (specs/20261221-service-desk-portal, AC-8.1; the scanner is
 * projects-ui's). It reads EVERY `.tsx` under `src/` with the TypeScript parser, so a page added later is covered
 * the moment it exists. It flags JSX text, a string literal child and a string value of a user-facing attribute.
 *
 * When this fails: move the text into `src/strings/<namespace>.ts` and take it from `useStrings()`.
 */

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** JSX attributes whose string value a user (or a screen reader) reads. */
const USER_FACING_ATTRIBUTES = new Set([
  'aria-label',
  'aria-description',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'title',
  'placeholder',
  'alt',
  'label',
])

const HAS_LETTER = /\p{L}/u

/** Returns every piece of hardcoded user-facing text found in a TSX source, as `where: text`. */
export function findHardcodedStrings(fileName: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found: string[] = []
  const at = (node: ts.Node) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
    return `${fileName}:${line + 1}`
  }
  const stringValue = (node: ts.Expression | undefined): string | undefined =>
    node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      const text = node.text.trim()
      if (HAS_LETTER.test(text)) found.push(`${at(node)}: JSX text "${text}"`)
    } else if (ts.isJsxExpression(node) && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      const text = stringValue(node.expression)
      if (text !== undefined && HAS_LETTER.test(text)) found.push(`${at(node)}: JSX string child "${text}"`)
    } else if (ts.isJsxAttribute(node) && USER_FACING_ATTRIBUTES.has(node.name.getText(sourceFile))) {
      const init = node.initializer
      const text =
        init && ts.isStringLiteral(init)
          ? init.text
          : init && ts.isJsxExpression(init)
            ? stringValue(init.expression)
            : undefined
      if (text !== undefined && HAS_LETTER.test(text)) {
        found.push(`${at(node)}: ${node.name.getText(sourceFile)}="${text}"`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return found
}

/** Every non-test `.tsx` under src/, except the strings destination and what only tests use. */
function listScannedFiles(dir = SRC_DIR): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      return entry.name === 'strings' || entry.name === 'test-support' ? [] : listScannedFiles(full)
    }
    return entry.name.endsWith('.tsx') && !/\.(test|spec)\.tsx$/.test(entry.name) ? [full] : []
  })
}

describe('findHardcodedStrings (the scanner itself can fail)', () => {
  it('flags JSX text', () => {
    expect(findHardcodedStrings('a.tsx', 'export const A = () => <p>Save changes</p>')).toHaveLength(1)
  })

  it('flags a string literal child and a template-literal child', () => {
    const found = findHardcodedStrings('a.tsx', "export const A = () => <p>{'Save'}{`Cancel`}</p>")
    expect(found).toHaveLength(2)
  })

  it.each(['aria-label', 'title', 'placeholder', 'alt', 'label'])('flags a hardcoded %s', (attr) => {
    expect(findHardcodedStrings('a.tsx', `export const A = () => <input ${attr}="Search assets" />`)).toHaveLength(1)
    expect(findHardcodedStrings('a.tsx', `export const A = () => <input ${attr}={'Search assets'} />`)).toHaveLength(1)
  })

  it('reports the file and line', () => {
    const [hit] = findHardcodedStrings('pages/X.tsx', 'export const A = () => (\n  <p>\n    Hello\n  </p>\n)')
    expect(hit).toContain('pages/X.tsx:')
    expect(hit).toContain('Hello')
  })

  it('does not flag copy that comes from strings, technical attributes, or separators', () => {
    const source = `
      import { strings } from '../strings'
      export const A = ({ n }: { n: number }) => (
        <section className="flex gap-2" data-testid="desk-x" role="status" aria-label={strings.common.save} id={\`row-\${n}\`}>
          <span>{strings.common.save}</span>
          <span>/</span>
          <span>{'·'}</span>
          <span>{n > 1 && n < 3 ? 'x' : 'y'}</span>
        </section>
      )`
    expect(findHardcodedStrings('a.tsx', source)).toEqual([])
  })
})

describe('no hardcoded user-facing strings in src/', () => {
  const files = listScannedFiles()

  it('scans the components and pages it is supposed to (the walk is not silently empty)', () => {
    const relative = files.map((file) => path.relative(SRC_DIR, file))
    expect(relative).toEqual(
      expect.arrayContaining([path.join('components', 'PortalFrame.tsx'), path.join('components', 'views.tsx')]),
    )
    expect(relative.some((file) => file.startsWith('strings'))).toBe(false)
  })

  it.each(files.map((file) => [path.relative(SRC_DIR, file), file]))('%s has no inline copy', (_name, file) => {
    expect(findHardcodedStrings(path.relative(SRC_DIR, file), readFileSync(file, 'utf-8'))).toEqual([])
  })
})
