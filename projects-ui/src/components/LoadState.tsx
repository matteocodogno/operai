import { Banner, SkeletonRows, VisuallyHidden } from '@operai/ui'
import { errorMessage, statusOf } from '../lib/errors'
import { strings } from '../strings'
import PermissionDenied from './PermissionDenied'
import type { PermissionDeniedProps } from './PermissionDenied'

/**
 * The loading state (building-pages § 2): a polite live line plus skeleton rows. `projects-loading` means "the page is
 * loading", so a card that loads on its own, while the other cards do not wait, passes its own `testId`.
 */
export function Loading({
  label,
  rows = 3,
  actions = 2,
  testId = 'projects-loading',
}: {
  label: string
  rows?: number
  actions?: number
  testId?: string
}) {
  return (
    <div data-testid={testId}>
      <VisuallyHidden live role="status">
        {label}
      </VisuallyHidden>
      <SkeletonRows rows={rows} actions={actions} />
    </div>
  )
}

/**
 * The failed-load state: 403 → PermissionDenied; 503 → the "authorization
 * service unavailable" banner (ADR 20260716-refund-api-authorization-enforcing-resource-server); anything else → a warning banner
 * with the Problem detail. Each with Retry except the 403.
 */
export function LoadFailure({
  error,
  onRetry,
  testId = 'projects-load-error',
  denied,
}: {
  error: unknown
  onRetry: () => void
  /** A card inside a page names its own banner; the Retry button's id follows it. */
  testId?: string
  /** How a card draws the 403, which on its own replaces the page. */
  denied?: PermissionDeniedProps
}) {
  const status = statusOf(error)
  if (status === 403) return <PermissionDenied {...denied} />
  const auth = status === 503
  return (
    <Banner
      tone="warning"
      data-testid={testId}
      title={auth ? strings.common.authUnavailable.heading : strings.common.loadErrorTitle}
      onRetry={onRetry}
      retryLabel={strings.common.retry}
      retryTestId={`${testId}-retry`}
    >
      {auth ? strings.common.authUnavailable.body : errorMessage(error)}
    </Banner>
  )
}

/** A write refused because the record changed meanwhile (409 version_conflict / 428): reload, then retry. */
export function StaleWriteBanner({
  onReload,
  testId = 'projects-stale-write',
}: {
  onReload: () => void
  /** A card inside a page names its own banner; the reload button's id follows it. */
  testId?: string
}) {
  return (
    <Banner
      tone="danger"
      data-testid={testId}
      title={strings.common.staleWrite.title}
      onRetry={onReload}
      retryLabel={strings.common.reload}
      retryTestId={`${testId}-reload`}
    >
      {strings.common.staleWrite.body}
    </Banner>
  )
}

/** The compact, auto-dismissing confirmation of the person's own action (INC-19). */
export function Saved({
  message,
  onDismiss,
  testId = 'projects-saved',
}: {
  message: string
  onDismiss: () => void
  testId?: string
}) {
  return (
    <Banner
      tone="success"
      compact
      autoDismiss
      onDismiss={onDismiss}
      dismissLabel={strings.common.dismiss}
      data-testid={testId}
    >
      {message}
    </Banner>
  )
}
