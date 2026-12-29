// @vitest-environment jsdom
/** A ticket's attachments (design § S5): what a download that fails, or one that comes late, leaves behind. */
import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openDownload } from '../lib/download'
import { catalogs } from '../strings'
import { ACME, fakeApi, problem, renderPortal, reply, signedIn } from '../test-support/portal'
import { file, ticket } from '../test-support/tickets'

vi.mock('../lib/download', async (actual) => ({
  ...(await actual<typeof import('../lib/download')>()),
  openDownload: vi.fn(),
}))

const t = catalogs.en.tickets
const TICKET = `GET /desks/${ACME.id}/tickets/tk-1`
const URL_OF_LOG = `${TICKET}/files/file-log/url`
const link = () => reply(200, { url: 'https://bucket.example/o?sig=1', expiresAt: '2026-12-01T10:01:00.000Z' })

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en'])
  vi.mocked(openDownload).mockClear()
})

async function open(answer: () => Response | Promise<Response>) {
  const api = fakeApi({
    'GET /me': signedIn(),
    [TICKET]: () => reply(200, ticket({ mine: true, editable: true, files: [file()] })),
    [URL_OF_LOG]: answer,
  })
  const page = renderPortal(`/d/${ACME.id}/t/tk-1`)
  const press = async () => page.user.click(await screen.findByRole('button', { name: 'Download export.log' }))
  return { api, press, ...page }
}
const settled = () => new Promise((done) => setTimeout(done, 20))

describe('downloading a file', () => {
  it('takes the last failure away when it is tried again and works', async () => {
    const { api, press } = await open(() => problem(503, 'storage_unavailable'))
    await press()
    await screen.findByRole('alert')
    api.routes[URL_OF_LOG] = link
    await press()
    await waitFor(() => expect(openDownload).toHaveBeenCalled())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not read the ticket again when only the download failed', async () => {
    const { api, press } = await open(() => problem(503, 'storage_unavailable'))
    await press()
    await screen.findByRole('alert')
    await settled()
    expect(api.count(TICKET)).toBe(1)
  })

  it('reads nothing when the answer comes once the guest is on the form', async () => {
    let release!: (answer: Response) => void
    const { api, press, user } = await open(() => new Promise<Response>((done) => (release = done)))
    await press()
    await user.click(screen.getByRole('button', { name: catalogs.en.editTicket.edit }))
    release(problem(404, 'file_not_found'))
    await settled()
    expect(api.count(TICKET)).toBe(1)
    expect(screen.queryByText(t.files.gone('export.log'))).toBeNull()
  })
})
