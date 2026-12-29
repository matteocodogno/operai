/**
 * The path a guest goes back to after signing in. It comes from the address bar, so only a path of this portal is
 * accepted: it starts with a single `/`, and reading it as a URL neither leaves the origin nor turns into `//host`.
 */
const BASE = 'https://portal.invalid'

/** A tab or a newline is dropped by the URL parser and a backslash is read as `/`, so none may be in it. */
const hasUnsafeCharacter = (value: string) =>
  [...value].some((character) => character === '\\' || character < ' ' || character === '\u007f')

export function safeNext(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || hasUnsafeCharacter(value)) {
    return undefined
  }
  const url = new URL(value, BASE)
  if (url.origin !== BASE || url.pathname.startsWith('//') || url.pathname === '/sign-in') return undefined
  return url.pathname + url.search + url.hash
}
