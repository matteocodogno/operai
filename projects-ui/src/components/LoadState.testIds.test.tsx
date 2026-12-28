/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DeskStatusBadge } from './Badges'
import { Loading, Saved, StaleWriteBanner } from './LoadState'

afterEach(cleanup)

describe('the shared load-state blocks serve a card inside a page as well as the page (design § Component reuse)', () => {
  it('Loading keeps the page test id and takes another for a card, so a page waiting on one never sees the other', () => {
    const { rerender } = render(<Loading label="Loading…" />)
    expect(screen.getByTestId('projects-loading')).not.toBeNull()
    rerender(<Loading label="Loading the service desk…" rows={2} testId="project-desk-loading" />)
    expect(screen.queryByTestId('projects-loading')).toBeNull()
    expect(screen.getByTestId('project-desk-loading').textContent).toContain('Loading the service desk…')
  })

  it('Saved keeps its test id and takes another for a card', () => {
    const { rerender } = render(<Saved message="Done." onDismiss={() => undefined} />)
    expect(screen.getByTestId('projects-saved').textContent).toContain('Done.')
    rerender(<Saved message="Done." onDismiss={() => undefined} testId="project-desk-saved" />)
    expect(screen.queryByTestId('projects-saved')).toBeNull()
    expect(screen.getByTestId('project-desk-saved')).not.toBeNull()
  })

  it('StaleWriteBanner keeps its test ids and takes others for a card; Reload calls back', () => {
    const reload = vi.fn()
    const { rerender } = render(<StaleWriteBanner onReload={reload} />)
    expect(screen.getByTestId('projects-stale-write')).not.toBeNull()
    expect(screen.getByTestId('projects-stale-write-reload')).not.toBeNull()
    rerender(<StaleWriteBanner onReload={reload} testId="project-desk-stale-write" />)
    expect(screen.queryByTestId('projects-stale-write')).toBeNull()
    fireEvent.click(screen.getByTestId('project-desk-stale-write-reload'))
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('DeskStatusBadge (one badge map in Badges.tsx)', () => {
  it('says Active or Deactivated', () => {
    const { rerender } = render(<DeskStatusBadge active />)
    expect(screen.getByTestId('project-desk-status-badge').textContent).toBe('Active')
    rerender(<DeskStatusBadge active={false} />)
    expect(screen.getByTestId('project-desk-status-badge').textContent).toBe('Deactivated')
  })
})
