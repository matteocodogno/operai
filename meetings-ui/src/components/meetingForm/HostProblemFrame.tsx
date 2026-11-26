import { Banner, Button, StatePanel, resolveLocale } from '@operai/ui'
import PermissionDenied from '../PermissionDenied'
import { strings } from '../../strings'
import type { HostProblem } from './useHostLookup'

/**
 * What a form shows in place of itself when its host record cannot be used: no access, gone or closed,
 * or could not be checked (with Retry). `onStandalone` offers "start without a record"; leave it out for
 * a Back-only frame. Test ids are `<testIdPrefix>-host-not-found` and `<testIdPrefix>-host-unavailable`.
 */
export function HostProblemFrame({
  problem,
  entityName,
  onRetry,
  onStandalone,
  testIdPrefix = 'meetings-new',
}: {
  problem: HostProblem
  entityName: string
  onRetry: () => void
  onStandalone?: () => void
  testIdPrefix?: string
}) {
  const t = strings.newMeeting

  if (problem === 'forbidden') return <PermissionDenied />

  if (problem === 'notFound') {
    return (
      <StatePanel
        title={t.host.notFound.title}
        testId={`${testIdPrefix}-host-not-found`}
        action={
          onStandalone && (
            <Button variant="secondary" onClick={onStandalone}>
              {t.host.notFound.standalone}
            </Button>
          )
        }
      >
        {t.host.notFound.body}
      </StatePanel>
    )
  }

  return (
    <Banner
      tone="warning"
      title={t.host.unavailable.title(entityName.toLocaleLowerCase(resolveLocale()))}
      data-testid={`${testIdPrefix}-host-unavailable`}
      onRetry={onRetry}
      retryLabel={strings.common.retry}
      actions={
        onStandalone && (
          <Button size="sm" variant="secondary" onClick={onStandalone}>
            {t.host.unavailable.standalone}
          </Button>
        )
      }
    >
      {t.host.unavailable.body}
    </Banner>
  )
}
