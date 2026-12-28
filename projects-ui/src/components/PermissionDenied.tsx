import { StatePanel } from '@operai/ui'
import type { StatePanelProps } from '@operai/ui'
import { strings } from '../strings'

export type PermissionDeniedProps = Pick<StatePanelProps, 'headingLevel' | 'focusOnMount'> & { testId?: string }

/**
 * The 403 state: replaces the page, takes focus, offers no retry (not transient). A card inside a page passes its own
 * heading level and test id, and takes no focus: the rest of the page is still there.
 */
export default function PermissionDenied({
  headingLevel = 2,
  focusOnMount = true,
  testId = 'projects-permission-denied',
}: PermissionDeniedProps) {
  return (
    <StatePanel
      role="alert"
      focusOnMount={focusOnMount}
      headingLevel={headingLevel}
      title={strings.common.permissionDenied.heading}
      testId={testId}
      headingTestId={`${testId}-heading`}
    >
      {strings.common.permissionDenied.body}
    </StatePanel>
  )
}
