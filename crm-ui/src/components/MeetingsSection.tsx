import type { ReactNode } from 'react'
import { Banner, Card } from '@operai/ui'
import { strings } from '../strings'
import { Loading } from './LoadState'
import { useExtensionSeam } from '../lib/extensionSeam'
import ExtensionContain from './ExtensionContain'


type MeetingsEntity = { entityType: 'deal' | 'company'; entityId: string }

/**
 * `{ dealId }` is the deal page's existing call; `{ entityType, entityId }` is the general form
 * (the company page, specs/20261126-meeting-scheduling AC-6.2).
 */
export type MeetingsSectionProps = { dealId: string } | MeetingsEntity

const entityOf = (props: MeetingsSectionProps): MeetingsEntity =>
  'dealId' in props ? { entityType: 'deal', entityId: props.dealId } : props

/** The host's loading and fallback copy and test id, per entity type (read at render, so the language in force applies). */
const copyOf = (entityType: MeetingsEntity['entityType']) =>
  entityType === 'company'
    ? { copy: strings.companies.meetings, testId: 'crm-company-meetings' }
    : { copy: strings.deals.meetings, testId: 'crm-deal-meetings' }

/** The host's own card: the section keeps its heading whatever happens to the remote (AC-11.6). */
function MeetingsCard({ entityType, children }: { entityType: MeetingsEntity['entityType']; children: ReactNode }) {
  const { copy, testId } = copyOf(entityType)
  return (
    <Card title={copy.heading} data-testid={testId}>
      {children}
    </Card>
  )
}

const unavailableOf = (entityType: MeetingsEntity['entityType']) => (
  <MeetingsCard entityType={entityType}>
    <Banner tone="info" data-testid={`${copyOf(entityType).testId}-unavailable`}>
      {copyOf(entityType).copy.unavailable}
    </Banner>
  </MeetingsCard>
)

const loadingOf = (entityType: MeetingsEntity['entityType']) => (
  <MeetingsCard entityType={entityType}>
    <Loading label={copyOf(entityType).copy.loading} rows={2} />
  </MeetingsCard>
)

/**
 * MeetingsSection — the "Meetings" card of the deal page (specs/20261104-meetings AC-11.2) and of
 * the company page (specs/20261126-meeting-scheduling AC-6.2).
 * The panel is Meetings' own, a federated component loaded through the shell's
 * `shell/extensions` seam with `{hostApp:'crm', entityType, entityId}`
 * (ADR 20261104-host-extension-federated-panel-through-the-shell). crm-ui imports the seam dynamically: a shell that predates the
 * expose, a failing import or a module without `HostExtension` renders this
 * card's own fallback with the same heading, and the rest of the page is
 * unaffected (AC-11.6, ADR 20260803-suite-version-generated-file-federated-export). No retry: a failed module import is cached,
 * so the fallback says to reload the page.
 *
 * A company lists only the meetings whose host is that company, not its deals' (AC-6.2).
 */
export default function MeetingsSection(props: MeetingsSectionProps) {
  const { entityType, entityId } = entityOf(props)
  const seam = useExtensionSeam()

  if (seam.status === 'loading') return loadingOf(entityType)
  if (seam.status === 'failed') return unavailableOf(entityType)
  const { HostExtension } = seam
  return (
    <ExtensionContain
      widget="the Meetings section"
      resetKey={`${entityType}:${entityId}`}
      fallback={unavailableOf(entityType)}
    >
      <HostExtension
        name="meetings.hostMeetings"
        props={{ hostApp: 'crm', entityType, entityId }}
        fallback={unavailableOf(entityType)}
        loading={loadingOf(entityType)}
      />
    </ExtensionContain>
  )
}
