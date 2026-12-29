/**
 * Opening a file. The address is a presigned one that projects-api answers with; only a web address is followed
 * (`http` for a local bucket alone), and the bucket answers it as an attachment, so the page stays. It opens in
 * this tab: a window opened after waiting for the answer is blocked by phone browsers (design § S5).
 */
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1']

/** The value as written when it is a web address the portal may show or open, else null. */
export function webAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    const local = url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname)
    return url.protocol === 'https:' || local ? value : null
  } catch {
    return null
  }
}

/** The portal's one navigation by hand (lib/boundaries.test.ts). */
export function openDownload(url: string): void {
  if (webAddress(url) !== null) window.location.assign(url)
}
