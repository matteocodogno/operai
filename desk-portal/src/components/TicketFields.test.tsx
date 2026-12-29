// @vitest-environment jsdom
/** The fields both ticket forms share: where the focus goes (design § Accessibility) and the toolbar's words. */
import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { catalogs } from '../strings'
import { attach, button, CREATE, desk, filled, openForm, sendButton, textFile } from '../test-support/newTicket'
import { problem } from '../test-support/portal'

const t = catalogs.en.newTicket

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en'])
})

const attachFiles = () => button(t.attachments.add)
const remove = (name: string) => button(catalogs.en.tickets.files.remove(name))

it('names the picture button in the portal’s words', async () => {
  desk()
  await openForm()
  expect(button(t.images.insert)).toBeTruthy()
})

it('puts the focus on Attach files when the server refuses a file', async () => {
  const { user } = await filled({ [CREATE]: problem(422, 'file_too_large') })
  attach(textFile())
  await user.click(sendButton())
  await screen.findByText(t.fileRefused)
  expect(document.activeElement).toBe(attachFiles())
})

describe('removing a chosen file', () => {
  async function three() {
    desk()
    const page = await openForm()
    attach(textFile('a.txt'), textFile('b.txt'), textFile('c.txt'))
    return page
  }

  it('moves the focus to the next file, the first one removed included', async () => {
    const { user } = await three()
    await user.click(remove('a.txt'))
    await waitFor(() => expect(document.activeElement).toBe(remove('b.txt')))
  })

  it('moves the focus to Attach files after the last one', async () => {
    const { user } = await three()
    await user.click(remove('c.txt'))
    await waitFor(() => expect(document.activeElement).toBe(attachFiles()))
  })
})
