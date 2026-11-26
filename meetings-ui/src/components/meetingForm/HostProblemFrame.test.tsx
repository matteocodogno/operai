/**
 * @vitest-environment jsdom
 *
 * The frame a form shows in place of itself when its host record cannot be used (AC-1.5, AC-1.6, AC-1.1).
 */
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../../strings'
import { HostProblemFrame } from './HostProblemFrame'

afterEach(cleanup)

describe('HostProblemFrame', () => {
  it('forbidden: the permission-denied state, no retry, no standalone', () => {
    render(<HostProblemFrame problem="forbidden" entityName="Deal" onRetry={vi.fn()} onStandalone={vi.fn()} />)
    expect(screen.getByTestId('meetings-permission-denied')).not.toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('not found: one panel, with the standalone option when offered', async () => {
    const onStandalone = vi.fn()
    render(<HostProblemFrame problem="notFound" entityName="Deal" onRetry={vi.fn()} onStandalone={onStandalone} />)
    const panel = screen.getByTestId('meetings-new-host-not-found')
    expect(within(panel).getByRole('heading', { name: en.newMeeting.host.notFound.title })).not.toBeNull()
    expect(within(panel).getByText(en.newMeeting.host.notFound.body)).not.toBeNull()
    await userEvent.click(within(panel).getByRole('button', { name: en.newMeeting.host.notFound.standalone }))
    expect(onStandalone).toHaveBeenCalledTimes(1)
  })

  it('not found without onStandalone: the same copy and no button (Back only)', () => {
    render(<HostProblemFrame problem="notFound" entityName="Deal" onRetry={vi.fn()} />)
    expect(screen.getByRole('heading', { name: en.newMeeting.host.notFound.title })).not.toBeNull()
    expect(screen.getByText(en.newMeeting.host.notFound.body)).not.toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('unavailable: the warning names the entity in lower case and Retry calls onRetry', async () => {
    const onRetry = vi.fn()
    const onStandalone = vi.fn()
    render(<HostProblemFrame problem="unavailable" entityName="Deal" onRetry={onRetry} onStandalone={onStandalone} />)
    const banner = screen.getByTestId('meetings-new-host-unavailable')
    expect(within(banner).getByText(en.newMeeting.host.unavailable.title('deal'))).not.toBeNull()
    expect(within(banner).getByText(en.newMeeting.host.unavailable.body)).not.toBeNull()
    await userEvent.click(within(banner).getByRole('button', { name: en.common.retry }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    await userEvent.click(within(banner).getByRole('button', { name: en.newMeeting.host.unavailable.standalone }))
    expect(onStandalone).toHaveBeenCalledTimes(1)
  })

  it('unavailable without onStandalone: Retry only', () => {
    render(<HostProblemFrame problem="unavailable" entityName="Deal" onRetry={vi.fn()} />)
    const names = screen.getAllByRole('button').map((button) => button.textContent)
    expect(names).toEqual([en.common.retry])
  })

  it('the test ids follow the prefix', () => {
    const { rerender } = render(<HostProblemFrame problem="notFound" entityName="Deal" onRetry={vi.fn()} testIdPrefix="meetings-schedule" />)
    expect(screen.getByTestId('meetings-schedule-host-not-found')).not.toBeNull()
    rerender(<HostProblemFrame problem="unavailable" entityName="Deal" onRetry={vi.fn()} testIdPrefix="meetings-schedule" />)
    expect(screen.getByTestId('meetings-schedule-host-unavailable')).not.toBeNull()
  })
})
