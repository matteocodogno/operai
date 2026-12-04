import {
  Badge,
  Banner,
  Button,
  Card,
  Icon,
  Menu,
  MenuItem,
  Spinner,
  StatusBadge,
  VisuallyHidden,
  formatDateTime,
} from '@operai/ui'
import { useEffect, useRef, useState } from 'react'
import { SUMMARY_STATUS_MEANING } from '../../lib/statusMeanings'
import { regenerateSummary, retrySummary } from '../../lib/meetingsApi'
import type { Meeting, Summary } from '../../lib/types'
import { strings } from '../../strings'
import { aiErrorMessage } from '../aiError'
import { AiText } from '../AiText'
import { clockOf } from '../transcript/exportText'
import { DeleteSummaryDialog } from './DeleteSummaryDialog'
import { SummaryEditor } from './SummaryEditor'

export type SummaryCardProps = {
  meeting: Meeting
  summary: Summary
  /** The meeting already holds 20 summaries: Regenerate waits (AC-7.3). */
  atLimit: boolean
  /** Takes focus once (the card just created, F10). */
  focus: boolean
  /** A write returned this summary (a regeneration, a retry, an edit): show it. */
  onResult: (summary: Summary) => void
  /** An action failed: the panel shows the message. */
  onError: (message: string) => void
  /** The summary was deleted. */
  onDeleted: (id: string) => void
  /** The list should load again (after a stale write). */
  onReload: () => void
}

/** The ranges a summary was made without, as "00:05:00–00:07:00, 00:20:00–00:21:00"; null when there are none. */
const gapRanges = (summary: Summary): string | null => {
  const gaps = summary.possiblyIncomplete?.gaps ?? []
  return gaps.length === 0 ? null : gaps.map((gap) => `${clockOf(gap.startMs)}–${clockOf(gap.endMs)}`).join(', ')
}

/**
 * The summary as plain text: the template name, the service-written "may be incomplete" label with its
 * ranges when the transcript had gaps (AC-7.13), then each section's heading and body (AC-7.11).
 */
const summaryText = (summary: Summary): string => {
  const ranges = gapRanges(summary)
  const incomplete =
    summary.possiblyIncomplete == null
      ? []
      : [
          ranges === null
            ? strings.summaries.incomplete.label
            : `${strings.summaries.incomplete.label}\n${strings.summaries.incomplete.ranges(ranges)}`,
        ]
  return [
    summary.template.name,
    ...incomplete,
    ...(summary.sections ?? []).map((section) => `${section.heading}\n${section.body}`),
  ].join('\n\n')
}

/**
 * One summary. Everything the AI wrote is rendered as plain text — React text nodes, its paragraphs and
 * lists laid out by `AiText`, never HTML or Markdown (ADR 20261104-ai-output-structured-validated-plain-text).
 */
export function SummaryCard({
  meeting,
  summary,
  atLimit,
  focus,
  onResult,
  onError,
  onDeleted,
  onReload,
}: SummaryCardProps) {
  const t = strings.summaries
  const [busy, setBusy] = useState<'regenerate' | 'retry' | null>(null)
  const [copied, setCopied] = useState<'copied' | 'copyFailed' | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // When the editor closes, focus returns to the card.
  const wasEditing = useRef(false)
  useEffect(() => {
    if (editing) wasEditing.current = true
    else if (wasEditing.current) {
      wasEditing.current = false
      root.current?.focus()
    }
  }, [editing])
  // Politely announce a summary that was generating when it becomes ready (F10).
  const [wasGenerating, setWasGenerating] = useState(summary.status === 'generating')
  if (summary.status === 'generating' && !wasGenerating) setWasGenerating(true)

  useEffect(() => {
    if (focus) root.current?.focus()
  }, [focus])

  const act = async (kind: 'regenerate' | 'retry') => {
    setBusy(kind)
    try {
      onResult(await (kind === 'regenerate' ? regenerateSummary : retrySummary)(meeting.id, summary.id))
    } catch (error) {
      onError(aiErrorMessage(error, t.rateLimited))
    } finally {
      setBusy(null)
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(summaryText(summary))
      setCopied('copied')
    } catch {
      setCopied('copyFailed')
    }
  }

  const author = summary.author.name ?? t.formerAuthor
  const generating = summary.status === 'generating'
  const failed = summary.status === 'failed'
  // The label qualifies content, so it shows only once there is some (AC-7.13).
  const incomplete = summary.status === 'ready' && summary.possiblyIncomplete != null
  const ranges = incomplete ? gapRanges(summary) : null
  // The agenda the summary followed, as it was when it was asked for (later changes never touch it).
  const agenda = summary.agenda != null && summary.agenda.length > 0 ? summary.agenda : null
  return (
    <div ref={root} tabIndex={-1} data-testid={`meetings-summary-${summary.id}`}>
      <Card title={summary.template.name} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(generating || failed) && (
            <StatusBadge status={SUMMARY_STATUS_MEANING[summary.status]}>
              {strings.common.status.summary[summary.status]}
            </StatusBadge>
          )}
          <Badge tone="accent" glyph={<Icon name="sparkle" />}>
            {t.aiGenerated}
          </Badge>
          <Badge>{t.languages[summary.language]}</Badge>
          {agenda !== null && (
            <Badge data-testid="meetings-summary-follows-agenda">{strings.agenda.summary.basedOn}</Badge>
          )}
          {summary.edited && <Badge>{t.edited}</Badge>}
          {summary.stale && <Badge tone="warning">{t.stale}</Badge>}
          {incomplete && (
            <Badge tone="warning" glyph={<Icon name="alert" />}>
              {t.incomplete.label}
            </Badge>
          )}
        </div>
        <p className="text-xs text-soft">{t.byline(author, formatDateTime(summary.createdAt))}</p>
        {ranges !== null && <p className="text-xs text-soft">{t.incomplete.ranges(ranges)}</p>}
        {agenda !== null && (
          <details className="text-xs text-soft" data-testid="meetings-summary-agenda">
            <summary className="cursor-pointer">{strings.agenda.summary.agendaUsed}</summary>
            <ol className="mt-1 list-decimal pl-5">
              {agenda.map((point, index) => (
                <li key={index}>{point.title}</li>
              ))}
            </ol>
          </details>
        )}

        {generating && (
          <p className="flex items-center gap-2 text-sm text-soft">
            <Spinner /> {t.generating}
          </p>
        )}
        {failed && (
          <Banner
            tone="danger"
            compact
            onRetry={summary.can.retry ? () => void act('retry') : undefined}
            retryLabel={t.tryAgain}
          >
            {t.failed}
          </Banner>
        )}
        {summary.status === 'ready' &&
          (editing ? (
            <SummaryEditor
              meetingId={meeting.id}
              summary={summary}
              onCancel={() => setEditing(false)}
              onReload={() => {
                setEditing(false)
                onReload()
              }}
              onSaved={(saved) => {
                setEditing(false)
                onResult(saved)
              }}
            />
          ) : (
            <div className="flex flex-col gap-5">
              {(summary.sections ?? []).map((section, index) => (
                <section key={index} className="flex flex-col gap-1.5">
                  <h4 className="text-sm font-semibold text-text">{section.heading}</h4>
                  <AiText text={section.body} soft={section.notDiscussed} />
                </section>
              ))}
            </div>
          ))}

        <div className="flex flex-wrap items-center gap-2">
          {summary.status === 'ready' && (
            <Button variant="secondary" size="sm" onClick={() => void copy()}>
              <Icon name="copy" /> {t.copyAsText}
            </Button>
          )}
          {summary.status === 'ready' && meeting.can.summarise && (
            <Button
              variant="secondary"
              size="sm"
              busy={busy === 'regenerate'}
              aria-disabled={atLimit || undefined}
              onClick={() => (atLimit ? undefined : void act('regenerate'))}
            >
              <Icon name="refresh" /> {t.regenerate}
            </Button>
          )}
          {(summary.can.edit || summary.can.delete) && (
            <Menu
              trigger={<Icon name="more" />}
              triggerLabel={t.moreActions}
              triggerVariant="icon"
              align="end"
              testIdPrefix={`meetings-summary-menu-${summary.id}`}
            >
              {summary.can.edit && <MenuItem onClick={() => setEditing(true)}>{strings.common.edit}</MenuItem>}
              {summary.can.delete && <MenuItem onClick={() => setDeleting(true)}>{strings.common.delete}</MenuItem>}
            </Menu>
          )}
        </div>
        <VisuallyHidden live>
          {copied === 'copied'
            ? t.copied
            : copied === 'copyFailed'
              ? t.copyFailed
              : generating
                ? t.announceGenerating
                : wasGenerating && summary.status === 'ready'
                  ? t.announceReady
                  : ''}
        </VisuallyHidden>
      </Card>
      {deleting && (
        <DeleteSummaryDialog
          meetingId={meeting.id}
          summary={summary}
          onCancel={() => setDeleting(false)}
          onDeleted={() => {
            setDeleting(false)
            onDeleted(summary.id)
          }}
        />
      )}
    </div>
  )
}
