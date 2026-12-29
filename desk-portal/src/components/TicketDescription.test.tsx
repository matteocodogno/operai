// @vitest-environment jsdom
/** Which pictures of a ticket's text are asked for (design § S5): only a picture stored on this ticket. */
import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { ACME, fakeApi, renderPortal, reply, signedIn } from '../test-support/portal'
import { file, ticket } from '../test-support/tickets'

const t = catalogs.en.tickets
const TICKET = `GET /desks/${ACME.id}/tickets/tk-1`
const PICTURE = file({ id: 'img-1', kind: 'image', name: 'screen.png', type: 'image/png' })
const link = () => reply(200, { url: 'https://bucket.example/o?sig=1', expiresAt: '2026-12-01T10:01:00.000Z' })

beforeEach(() => void vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']))

const show = (fileId: string) => {
  const api = fakeApi({
    'GET /me': signedIn(),
    [TICKET]: () =>
      reply(
        200,
        ticket({
          description: { type: 'doc', content: [{ type: 'image', attrs: { fileId, alt: 'the screen' } }] },
          files: [file(), PICTURE],
        }),
      ),
    [`${TICKET}/files/img-1/url`]: link,
  })
  renderPortal(`/d/${ACME.id}/t/tk-1`)
  const asked = () => api.calls.filter((call) => call.request.endsWith('/url'))
  return { asked }
}

describe('a ticket with an attachment and a picture', () => {
  it('shows the picture', async () => {
    const { asked } = show('img-1')
    const picture = await screen.findByRole('img', { name: 'the screen' })
    expect(picture.getAttribute('src')).toBe('https://bucket.example/o?sig=1')
    expect(asked()).toHaveLength(1)
  })

  it.each(['file-log', 'never-arrived'])('asks no address for %s written as a picture', async (fileId) => {
    const { asked } = show(fileId)
    await screen.findByText(t.images.unavailable)
    expect(asked()).toEqual([])
  })
})
