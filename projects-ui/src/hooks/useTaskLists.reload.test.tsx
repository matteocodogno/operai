/**
 * @vitest-environment jsdom
 *
 * `reload` always reads the list on screen NOW (specs/20261221-service-desk AC-6.2). A write keeps the `reload` of the
 * render that started it; when the filter changes before the write answers, that old function must not abort the new
 * list's read and store the old one's answer, which would leave the board loading forever.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { MyTask } from '../lib/activitiesApi'
import { projectTask } from '../test-support/fakeApi'
import { useTaskLists } from './useTaskLists'
import type { TaskLister } from './useTaskLists'

afterEach(cleanup)

const listerOf = (id: string) =>
  vi.fn<TaskLister>(async (query) => {
    const items = query.status === 'open' ? [projectTask(id) as MyTask] : []
    return { items, total: items.length, page: 1, pageSize: 100 }
  })

const shown = (result: { current: ReturnType<typeof useTaskLists> }) => ({
  active: result.current.active.status,
  done: result.current.done.status,
  ids: result.current.active.data?.items.map((item) => item.id),
})

describe('useTaskLists: reload held across a change of list', () => {
  it('reads the new list again when the old render’s reload runs after the new list has loaded', async () => {
    const all = listerOf('plain')
    const tickets = listerOf('ticket')
    const { result, rerender } = renderHook(({ list }) => useTaskLists(list), { initialProps: { list: all } })
    await waitFor(() => expect(shown(result)).toEqual({ active: 'ready', done: 'ready', ids: ['plain'] }))
    const held = result.current.reload

    rerender({ list: tickets })
    await waitFor(() => expect(shown(result)).toEqual({ active: 'ready', done: 'ready', ids: ['ticket'] }))
    all.mockClear()
    tickets.mockClear()
    await act(async () => held())

    expect(shown(result)).toEqual({ active: 'ready', done: 'ready', ids: ['ticket'] })
    expect(all).not.toHaveBeenCalled()
    expect(tickets).toHaveBeenCalledTimes(2)
  })

  it('does not strand the new list in `loading` when the old reload runs while it is still being read', async () => {
    const all = listerOf('plain')
    const tickets = listerOf('ticket')
    const { result, rerender } = renderHook(({ list }) => useTaskLists(list), { initialProps: { list: all } })
    await waitFor(() => expect(result.current.active.status).toBe('ready'))
    const held = result.current.reload

    rerender({ list: tickets })
    await act(async () => held())

    await waitFor(() => expect(shown(result)).toEqual({ active: 'ready', done: 'ready', ids: ['ticket'] }))
  })
})
