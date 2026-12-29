/**
 * The editor injects no <style> under the content policy (R-G8), so its rules are shipped in prosemirror.css. A
 * TipTap bump that changes them fails here.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The package exports no `./src/*`: read it beside the entry it does export.
const core = path.dirname(path.dirname(createRequire(import.meta.url).resolve('@tiptap/core')))
const source = readFileSync(path.join(core, 'src', 'style.ts'), 'utf-8')

describe('prosemirror.css', () => {
  it("is TipTap's own rules, all of them and nothing else", () => {
    const theirs = /export const style = `([\s\S]*)`/.exec(source)![1]!
    const ours = readFileSync(new URL('./prosemirror.css', import.meta.url), 'utf-8').replace(/^\/\*[\s\S]*?\*\/\n/, '')
    expect(theirs).toContain('.ProseMirror')
    expect(ours.trim()).toBe(theirs.trim())
  })
})
