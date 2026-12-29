/**
 * @vitest-environment jsdom
 *
 * The Title section of the Desk card and its dialog (specs/20261221-service-desk-portal AC-10.2 to AC-10.6; design W5, its two
 * tables; plan § Contracts and § The title rule). The card is rendered by the page's own wiring against a fake projects-api,
 * so each save is the real request: its path, its body, its `If-Match`. jsdom drops a line break from a one-line input as a
 * browser does, so the control character refused on screen here is a tab (design § Gaps).
 */
import { useCallback, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DeskProvider } from '../hooks/useDesk'
import { getProject } from '../lib/projectsApi'
import { ADA, fakeApi, problem, projectDetail } from '../test-support/fakeApi'
import type { FakeAnswer, FakeHandler } from '../test-support/fakeApi'
import type { DeskView } from '../lib/deskApi'
import type { Project } from '../lib/types'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch,
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  useSession: () => ({ data: { user: { id: 'u-ada', name: 'Ada Lovelace' } } }),
}))

import DeskCard from './DeskCard'

const DEFAULT = 'Service desk WellD'
const IS_DEFAULT = 'This desk has no title of its own, so this is the default.'
const SEEN = "Guests see it on this desk's pages and on the access email."
const UNSEEN = 'Guests do not see this desk while it is deactivated.'
const WHERE =
  "The client's people read this title, so write only what they may read. Guests see it at the top of this desk's pages, in the browser tab and on the access email (sender name, header and footer). The sign-in page and the email with the code always show the default title. Emails already sent do not change."
const HINT =
  'Up to 60 characters, shown as written in both languages. The project’s name already appears under it in the portal. Leave it empty to use the default, “Service desk WellD”.'
const REFUSED = 'This title could not be accepted. It can have up to 60 characters, with no tabs or line breaks.'
const BAD_CHARACTER = 'The title holds a character that cannot be used, such as a tab or a line break. Type it again.'
const tooLong = (n: number) => `The title can have at most 60 characters. This one has ${n}.`

const deskView = (over: Partial<DeskView> = {}): DeskView => ({
  id: 'd1',
  projectId: 'p1',
  active: true,
  activatedAt: '2026-12-01T09:00:00.000Z',
  deactivatedAt: null,
  defaultAssignee: { id: 'u-ada', name: 'Ada Lovelace', onProject: true },
  guests: [],
  version: 4,
  may: { manage: true },
  title: null,
  defaultTitle: DEFAULT,
  ...over,
})

const clientProject = (over: Partial<Project> = {}): Project =>
  projectDetail({ team: [], onProject: [ADA], onProjectComplete: true, ...over })

type Call = { method: string; path: string; body: unknown; ifMatch: string | null }
const calls: Call[] = []
const writes = () => calls.filter((call) => call.method !== 'GET')
const reads = (path: string) => calls.filter((call) => call.method === 'GET' && call.path === path).length

const server: { desk: DeskView | null; project: Project } = { desk: null, project: clientProject() }

const route =
  (handler: FakeHandler): FakeHandler =>
  (url, init) => {
    calls.push({
      method: init?.method ?? 'GET',
      path: url.pathname,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      ifMatch: new Headers(init?.headers).get('If-Match'),
    })
    return handler(url, init)
  }

/** The server's `PATCH` as the plan states it: the title is trimmed already, `null` removes it, the version moves by one. */
const saveTitle: FakeHandler = (_url, init) => {
  const { title } = JSON.parse(String(init?.body)) as { title: string | null }
  const current = server.desk!
  server.desk = { ...current, title, version: current.version + 1 }
  return { status: 200, body: server.desk }
}

const install = (patch: FakeHandler = saveTitle, read?: FakeHandler) =>
  apiFetch.mockImplementation(
    fakeApi({
      'GET /projects/p1/desk': route(
        read ??
          (() => (server.desk ? { status: 200, body: server.desk } : (problem(404, 'desk_not_found') as FakeAnswer))),
      ),
      'GET /projects/p1': route(() => ({ status: 200, body: server.project })),
      'PATCH /projects/p1/desk': route(patch),
    }),
  )

function Harness({ canManage = true, onOutdated }: { canManage?: boolean; onOutdated?: () => void }) {
  const [project, setProject] = useState(server.project)
  const outdated = useCallback(() => {
    onOutdated?.()
    getProject(project.id).then(setProject)
  }, [onOutdated, project.id])
  return (
    <DeskProvider projectId={project.id} enabled>
      <DeskCard project={project} canManage={canManage} onProjectChanged={outdated} />
    </DeskProvider>
  )
}

const renderCard = async (props: { onOutdated?: () => void } = {}) => {
  render(<Harness {...props} />)
  await screen.findByTestId('project-desk-assignee')
}

const section = () => screen.getByTestId('project-desk-title')
const value = () => screen.getByTestId('project-desk-title-value')
const change = () => screen.getByTestId('project-desk-title-change') as HTMLButtonElement
const open = () => {
  change().focus() // a real press focuses the button
  fireEvent.click(change())
}
const dialog = () => screen.getByRole('dialog')
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull()
const field = () => screen.getByLabelText('Title') as HTMLInputElement
const type = (text: string) => fireEvent.change(field(), { target: { value: text } })
const save = () => screen.getByTestId('project-desk-title-dialog-submit') as HTMLButtonElement
/** Enter in a one-line field submits its form. */
const enter = () => fireEvent.submit(field().closest('form')!)
const described = (element: Element) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
const nested = () => document.querySelectorAll('form form').length
const press = () => {
  save().focus()
  fireEvent.click(save())
}

beforeEach(() => {
  calls.length = 0
  server.desk = deskView()
  server.project = clientProject()
  window.scrollTo = () => undefined
  window.requestAnimationFrame = (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('W5: the Title section, by card state (AC-10.2, AC-10.5, AC-10.6)', () => {
  it('shows a manager of an active desk the default, both lines and Change', async () => {
    install()
    await renderCard()
    expect(within(section()).getByRole('heading', { level: 4, name: 'Title' })).not.toBeNull()
    expect(value().textContent).toBe(DEFAULT)
    expect(within(section()).getByText(IS_DEFAULT)).not.toBeNull()
    expect(within(section()).getByText(SEEN)).not.toBeNull()
    expect(change().textContent).toBe('Change')
    expect(change().getAttribute('aria-label')).toBe('Change title')
    expect(change().getAttribute('aria-haspopup')).toBe('dialog')
    expect(change().getAttribute('aria-disabled')).toBeNull()
    // The value is text, never a field on the page.
    expect(section().querySelector('input')).toBeNull()
  })

  it('shows an own title without the default line, even when it says the default’s words', async () => {
    server.desk = deskView({ title: 'Acme help' })
    install()
    await renderCard()
    expect(value().textContent).toBe('Acme help')
    expect(within(section()).queryByText(IS_DEFAULT)).toBeNull()
    cleanup()

    server.desk = deskView({ title: DEFAULT })
    install()
    await renderCard()
    expect(value().textContent).toBe(DEFAULT)
    expect(within(section()).queryByText(IS_DEFAULT)).toBeNull()
  })

  it('writes the title as text in a <bdi> that may break inside a word: markup and a web address are neither', async () => {
    server.desk = deskView({ title: '<b>x</b> https://x.test' })
    install()
    await renderCard()
    const bdi = value().querySelector('bdi')!
    expect(bdi.textContent).toBe('<b>x</b> https://x.test')
    expect(value().querySelector('b, a')).toBeNull()
    expect(value().className).toContain('wrap-anywhere')
  })

  it('sits between Default assignee and Guests, its Change after the assignee’s', async () => {
    install()
    await renderCard()
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(screen.getByTestId('project-desk-assignee'), section())).toBe(true)
    expect(follows(section(), screen.getByRole('heading', { level: 4, name: /^Guests/ }))).toBe(true)
    expect(follows(screen.getByTestId('project-desk-change'), change())).toBe(true)
  })

  it('on a deactivated desk says guests do not see it, and Change still works (AC-10.6)', async () => {
    server.desk = deskView({ active: false, deactivatedAt: '2026-12-10T09:00:00.000Z' })
    install()
    await renderCard()
    expect(within(section()).getByText(UNSEEN)).not.toBeNull()
    expect(within(section()).queryByText(SEEN)).toBeNull()
    expect(change().getAttribute('aria-disabled')).toBeNull()
    open()
    type('Later')
    press()
    await screen.findByText('Title saved.')
    expect(writes()[0]?.body).toEqual({ title: 'Later' })
  })

  it.each(['closed', 'cancelled'] as const)(
    'keeps Change reachable but unavailable on a %s project, described by the closed note; the title stays shown',
    async (state) => {
      server.project = clientProject({ state })
      server.desk = deskView({ title: 'Acme help' })
      install()
      await renderCard()
      expect(value().textContent).toBe('Acme help')
      expect(change().getAttribute('aria-disabled')).toBe('true')
      expect(change().disabled).toBe(false)
      expect(change().getAttribute('aria-describedby')).toBe(screen.getByTestId('project-desk-closed-note').id)
      fireEvent.click(change())
      noDialog()
      expect(writes()).toHaveLength(0)
    },
  )

  it.each([
    [
      true,
      'This project is closed or cancelled. Guests can be removed but not added, the default assignee and the title cannot be changed, and the desk can be deactivated.',
    ],
    [
      false,
      'This project is closed or cancelled. The desk cannot be reactivated, and the default assignee and the title cannot be changed. Guests can still be removed.',
    ],
  ])('the closed note names the title among what cannot be changed (active: %s)', async (active, note) => {
    server.project = clientProject({ state: 'closed' })
    server.desk = deskView({ active })
    install()
    await renderCard()
    expect(screen.getByTestId('project-desk-closed-note').textContent).toBe(note)
  })

  it('shows a reader the value and the lines, and no button (AC-10.5)', async () => {
    server.desk = deskView({ may: { manage: false } })
    install()
    await renderCard()
    expect(value().textContent).toBe(DEFAULT)
    expect(within(section()).getByText(IS_DEFAULT)).not.toBeNull()
    expect(within(section()).getByText(SEEN)).not.toBeNull()
    expect(within(section()).queryAllByRole('button')).toHaveLength(0)
  })

  it('is not there without a desk, while the card loads, when the read fails or is denied', async () => {
    const absent = () => expect(screen.queryByTestId('project-desk-title')).toBeNull()
    server.desk = null
    install()
    render(<Harness />)
    await screen.findByTestId('project-desk-none')
    absent()
    cleanup()

    install(saveTitle, () => new Promise<FakeAnswer>(() => undefined))
    render(<Harness />)
    await screen.findByTestId('project-desk-loading')
    absent()
    cleanup()

    install(saveTitle, () => problem(500, 'internal'))
    render(<Harness />)
    await screen.findByTestId('project-desk-load-error')
    absent()
    cleanup()

    install(saveTitle, () => problem(403, 'forbidden'))
    render(<Harness />)
    await screen.findByTestId('project-desk-denied')
    absent()
  })

  it('is not there when projects-api is older and answers no default title', async () => {
    server.desk = deskView({ title: undefined, defaultTitle: undefined })
    install()
    await renderCard()
    expect(screen.queryByTestId('project-desk-title')).toBeNull()
    // The rest of the card is as it was.
    expect(screen.getByTestId('project-desk-change')).not.toBeNull()
  })
})

describe('W5: the dialog (AC-10.2, AC-10.3)', () => {
  it('says where the client reads the title, and holds one empty focused field with the limit and the default', async () => {
    install()
    await renderCard()
    open()
    expect(within(dialog()).getByRole('heading', { name: 'Change title' })).not.toBeNull()
    expect(described(dialog())).toBe(WHERE)
    expect(document.activeElement).toBe(field())
    expect(field().value).toBe('')
    expect(field().type).toBe('text')
    expect(field().hasAttribute('maxlength')).toBe(false)
    expect(field().hasAttribute('placeholder')).toBe(false)
    expect(field().getAttribute('autocomplete')).toBe('off')
    expect(field().getAttribute('aria-required')).toBeNull()
    expect(described(field())).toBe(HINT)
    expect(save().textContent).toBe('Save')
    expect(within(dialog()).getByTestId('project-desk-title-dialog-cancel').textContent).toBe('Cancel')
    expect(nested()).toBe(0)
  })

  it('is prefilled with the desk’s own title', async () => {
    server.desk = deskView({ title: 'Acme help' })
    install()
    await renderCard()
    open()
    expect(field().value).toBe('Acme help')
  })

  it('cannot save what changes nothing: the same title between spaces, or empty on empty; Enter then does nothing', async () => {
    install()
    await renderCard()
    open()
    expect(save().disabled).toBe(true)
    type('   ')
    expect(save().disabled).toBe(true)
    enter()
    expect(writes()).toHaveLength(0)
    expect(dialog()).not.toBeNull()
    cleanup()

    server.desk = deskView({ title: 'Acme help' })
    install()
    await renderCard()
    open()
    expect(save().disabled).toBe(true)
    type('  Acme help  ')
    expect(save().disabled).toBe(true)
    enter()
    expect(writes()).toHaveLength(0)
    type('Acme Help')
    expect(save().disabled).toBe(false)
  })

  it('cannot save, on a desk with no title, what holds nothing that can be seen (D52); Enter does nothing', async () => {
    install()
    await renderCard()
    open()
    for (const text of ['\u200B', ' \u3164 \u2800 ', '\u00AD\u200E\u202E', '\u200B'.repeat(61)]) {
      type(text)
      expect({ text, disabled: save().disabled }).toEqual({ text, disabled: true })
      enter()
      fireEvent.blur(field())
      expect(field().getAttribute('aria-invalid')).toBeNull()
    }
    expect(writes()).toHaveLength(0)
    expect(dialog()).not.toBeNull()
    type('\u200Ba')
    expect(save().disabled).toBe(false)
  })

  it('removes the own title when the field holds only what cannot be seen: null is sent (D52)', async () => {
    server.desk = deskView({ title: 'Acme help' })
    install()
    await renderCard()
    open()
    type(' \u200B\u3164 ')
    expect(save().disabled).toBe(false)
    press()
    await screen.findByText('Title removed. Guests see the default title.')
    expect(writes()[0]?.body).toEqual({ title: null })
    expect(value().textContent).toBe(DEFAULT)
  })

  it('takes an invisible character added to the desk’s title as a change, and sends it as typed', async () => {
    server.desk = deskView({ title: 'Acme help' })
    install()
    await renderCard()
    open()
    type('Acme\u200B help')
    expect(save().disabled).toBe(false)
    press()
    await screen.findByText('Title saved.')
    expect(writes()[0]?.body).toEqual({ title: 'Acme\u200B help' })
  })

  it('sends the trimmed title with the card’s version, shows the answer, says so and returns focus to Change', async () => {
    install()
    await renderCard()
    open()
    type('  Acme  help ')
    enter()
    await screen.findByText('Title saved.')
    expect(writes()).toEqual([
      { method: 'PATCH', path: '/projects/p1/desk', body: { title: 'Acme  help' }, ifMatch: '"4"' },
    ])
    noDialog()
    expect(value().textContent).toBe('Acme  help')
    expect(within(section()).queryByText(IS_DEFAULT)).toBeNull()
    expect(document.activeElement).toBe(change())
    // Nothing is read again: the answer is the desk, and the next write carries its version.
    expect(reads('/projects/p1/desk')).toBe(1)
    open()
    type('Next')
    press()
    await waitFor(() => expect(writes()[1]?.ifMatch).toBe('"5"'))
  })

  it('removes the own title with an emptied field: null is sent and the default shows', async () => {
    server.desk = deskView({ title: 'Acme help' })
    install()
    await renderCard()
    open()
    type('  ')
    press()
    await screen.findByText('Title removed. Guests see the default title.')
    expect(writes()[0]?.body).toEqual({ title: null })
    expect(value().textContent).toBe(DEFAULT)
    expect(within(section()).getByText(IS_DEFAULT)).not.toBeNull()
    expect(document.activeElement).toBe(change())
  })

  it('cancels without sending, and opens afresh the next time', async () => {
    server.desk = deskView({ title: 'Acme help' })
    install()
    await renderCard()
    open()
    type('Half typed')
    fireEvent.click(screen.getByTestId('project-desk-title-dialog-cancel'))
    noDialog()
    expect(writes()).toHaveLength(0)
    open()
    expect(field().value).toBe('Acme help')
    fireEvent.keyDown(field(), { key: 'Escape' })
    noDialog()
    expect(document.activeElement).toBe(change())
  })
})

describe('W5: the dialog refuses what the server refuses (AC-10.4)', () => {
  const invalid = () => field().getAttribute('aria-invalid')

  it('keeps 61 pasted characters whole, names the count, focuses the field and sends nothing', async () => {
    install()
    await renderCard()
    open()
    const pasted = 'a'.repeat(61)
    type(`  ${pasted}  `)
    press()
    expect(screen.getByText(tooLong(61))).not.toBeNull()
    expect(field().value).toBe(`  ${pasted}  `)
    expect(invalid()).toBe('true')
    expect(described(field())).toContain(tooLong(61))
    await waitFor(() => expect(document.activeElement).toBe(field()))
    expect(writes()).toHaveLength(0)
  })

  it('sends 60 emoji: an emoji is one character', async () => {
    install()
    await renderCard()
    open()
    type('😀'.repeat(60))
    press()
    await screen.findByText('Title saved.')
    expect(writes()[0]?.body).toEqual({ title: '😀'.repeat(60) })
  })

  it('names 61 emoji as 61', async () => {
    install()
    await renderCard()
    open()
    type('😀'.repeat(61))
    press()
    expect(screen.getByText(tooLong(61))).not.toBeNull()
    expect(writes()).toHaveLength(0)
  })

  it.each(['\tAcme', 'Ac\tme', 'Acme\t', 'Ac\u0085me', 'Ac\u2028me'])(
    'refuses a control character wherever it stands, before trimming (%j)',
    async (text) => {
      install()
      await renderCard()
      open()
      type(text)
      press()
      expect(screen.getByText(BAD_CHARACTER)).not.toBeNull()
      expect(field().value).toBe(text)
      expect(invalid()).toBe('true')
      await waitFor(() => expect(document.activeElement).toBe(field()))
      expect(writes()).toHaveLength(0)
    },
  )

  it('checks a changed field when it is left, not an untouched one, and drops the message when it is edited', async () => {
    install()
    await renderCard()
    open()
    fireEvent.blur(field())
    expect(invalid()).toBeNull()
    type('a'.repeat(61))
    expect(invalid()).toBeNull()
    fireEvent.blur(field())
    expect(screen.getByText(tooLong(61))).not.toBeNull()
    type('a'.repeat(62))
    expect(screen.queryByText(tooLong(61))).toBeNull()
    expect(invalid()).toBeNull()
    expect(nested()).toBe(0)
  })

  it('shows the server’s refusal of the title under the field, keeps the text and lets it be tried again', async () => {
    install(() => problem(400, 'validation_failed', { field: 'title' }))
    await renderCard()
    open()
    type('Acme help')
    press()
    expect(await screen.findByText(REFUSED)).not.toBeNull()
    expect(field().value).toBe('Acme help')
    expect(invalid()).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(field()))
    expect(screen.queryByTestId('project-desk-title-dialog-error')).toBeNull()
    expect(save().disabled).toBe(false)
    expect(nested()).toBe(0)
    // Leaving the field does not take the server's answer back: the text it refused is still there.
    fireEvent.blur(field())
    expect(screen.getByText(REFUSED)).not.toBeNull()
    type('Acme help desk')
    expect(screen.queryByText(REFUSED)).toBeNull()
  })
})

describe('W5: the dialog, by what the save meets (AC-10.5, AC-10.6)', () => {
  it('while saving, disables the fields, says Saving… and cannot be dismissed', async () => {
    let answer: (a: FakeAnswer) => void = () => undefined
    install(() => new Promise<FakeAnswer>((resolve) => (answer = resolve)))
    await renderCard()
    open()
    type('Acme help')
    press()
    expect(save().textContent).toContain('Saving…')
    expect(field().closest('fieldset')!.disabled).toBe(true)
    expect((screen.getByTestId('project-desk-title-dialog-cancel') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(dialog()).not.toBeNull()
    enter()
    expect(writes()).toHaveLength(1)
    expect(nested()).toBe(0)
    answer({ status: 200, body: deskView({ title: 'Acme help', version: 5 }) })
    await screen.findByText('Title saved.')
  })

  it.each([
    [409, 'version_conflict'],
    [428, 'precondition_required'],
  ])(
    'closes on a card out of date (%i), says so, keeps nothing typed and shows the title as it now is after Reload',
    async (status, code) => {
      install(() => problem(status, code))
      await renderCard()
      open()
      type('Mine')
      press()
      expect(await screen.findByTestId('project-desk-stale-write')).not.toBeNull()
      noDialog()
      expect(value().textContent).toBe(DEFAULT)

      server.desk = deskView({ title: 'Theirs', version: 5 })
      fireEvent.click(screen.getByTestId('project-desk-stale-write-reload'))
      await waitFor(() => expect(value().textContent).toBe('Theirs'))
      open()
      expect(field().value).toBe('Theirs')
    },
  )

  it('on project_not_open blocks Save with the card’s message, then reads the card and project and focuses Status', async () => {
    const outdated = vi.fn()
    install(() => {
      server.project = clientProject({ state: 'closed' })
      return problem(409, 'project_not_open', { state: 'closed' })
    })
    await renderCard({ onOutdated: outdated })
    open()
    type('Acme help')
    press()
    expect((await screen.findByTestId('project-desk-title-dialog-error')).textContent).toBe(
      'This project was closed or cancelled, so this change was not made. You can still remove guests and deactivate the desk.',
    )
    expect(save().disabled).toBe(true)
    expect(field().value).toBe('Acme help')
    enter()
    expect(writes()).toHaveLength(1)
    expect(nested()).toBe(0)

    fireEvent.click(screen.getByTestId('project-desk-title-dialog-cancel'))
    await waitFor(() => expect(outdated).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(reads('/projects/p1/desk')).toBe(2))
    await waitFor(() => expect(change().getAttribute('aria-disabled')).toBe('true'))
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 4, name: 'Status' }))
  })

  it.each([
    [403, 'forbidden', 'You can no longer manage this project.'],
    [403, 'out_of_scope', 'You can no longer manage this project.'],
    [503, 'authz_unavailable', 'Authorization service unavailable.'],
    [500, 'internal', 'The server could not.'],
  ])('keeps the dialog and the text on %i %s, and Save can be pressed again', async (status, code, sentence) => {
    install(() => problem(status, code, {}, 'The server could not.'))
    await renderCard()
    open()
    type('Acme help')
    press()
    expect((await screen.findByTestId('project-desk-title-dialog-error')).textContent).toContain(sentence)
    expect(field().value).toBe('Acme help')
    expect(save().disabled).toBe(false)
    expect(nested()).toBe(0)
    press()
    await waitFor(() => expect(writes()).toHaveLength(2))
  })

  it('keeps the dialog and the text on a network failure, and saves on a second press', async () => {
    let attempts = 0
    install((url, init) => {
      if (attempts++ === 0) throw new TypeError('Failed to fetch')
      return saveTitle(url, init)
    })
    await renderCard()
    open()
    type('Acme help')
    press()
    expect((await screen.findByTestId('project-desk-title-dialog-error')).textContent).not.toBe('')
    expect(field().value).toBe('Acme help')
    press()
    await screen.findByText('Title saved.')
  })
})

describe('W5 in Italian (AC-10.2, AC-8.1)', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('lang')
    vi.resetModules()
  })

  it('says Titolo, the default line and Cambia, and the dialog speaks Italian', async () => {
    document.documentElement.setAttribute('lang', 'it')
    vi.resetModules()
    const Card = (await import('./DeskCard')).default
    const { DeskProvider: Provider } = await import('../hooks/useDesk')
    install()
    render(
      <Provider projectId="p1" enabled>
        <Card project={server.project} canManage onProjectChanged={() => undefined} />
      </Provider>,
    )
    const italian = await screen.findByTestId('project-desk-title')
    expect(within(italian).getByRole('heading', { level: 4, name: 'Titolo' })).not.toBeNull()
    expect(
      within(italian).getByText('Questo desk non ha un titolo proprio, quindi vale quello predefinito.'),
    ).not.toBeNull()
    expect(
      within(italian).getByText('Gli ospiti lo vedono nelle pagine di questo desk e nell’email di accesso.'),
    ).not.toBeNull()
    const button = within(italian).getByRole('button', { name: 'Cambia il titolo' })
    expect(button.textContent).toBe('Cambia')
    fireEvent.click(button)
    const input = screen.getByLabelText('Titolo') as HTMLInputElement
    expect(described(input)).toContain('Lascia vuoto per usare il titolo predefinito, “Service desk WellD”.')
    fireEvent.change(input, { target: { value: 'a'.repeat(61) } })
    fireEvent.submit(input.closest('form')!)
    expect(screen.getByText('Il titolo può avere al massimo 60 caratteri. Questo ne ha 61.')).not.toBeNull()
  })
})
