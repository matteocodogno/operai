import { useEffect, useState } from 'react'
import { Banner, Card, Skeleton, VisuallyHidden, formatDate, formatTime } from '@operai/ui'
import { getAvailability } from '../../lib/meetingsApi'
import type { Availability } from '../../lib/types'
import { strings } from '../../strings'
import AvailabilityStrip from './AvailabilityStrip'
import type { BusyInterval } from './AvailabilityStrip'

/** A meeting can last at most this long (AC-1.3); a longer planned time is not asked about (the server takes 50 h at most). */
const MAX_SLOT_MS = 3 * 60 * 60 * 1000

/** How long the inputs must stay still before availability is read again (design.md F3 §4). */
export const AVAILABILITY_DEBOUNCE_MS = 500

/** The most people one call may ask about: the caller and 30 invitees. */
const MAX_USER_IDS = 31

/** Someone whose time is read: an Operai person (the caller included); externals have no calendar here. */
export type AvailabilityPerson = { userId: string; name: string }

export type AvailabilityCardProps = {
  /** The planned start and end as the page holds them (`datetime-local` values, the viewer's wall-clock time). */
  start: string
  end: string
  /** The caller first, then the colleagues. Nobody: nothing to show. */
  people: readonly AvailabilityPerson[]
}

type Verdict = { kind: 'free' } | { kind: 'busy'; times: string } | { kind: 'unknown' }

type Known = { busy: BusyInterval[] } | null // null = unknown

type Outcome = { ok: true; byUser: Map<string, Known> } | { ok: false }

type Result = { key: string; attempt: number; outcome: Outcome }

const instantOf = (value: string) => (value === '' ? Number.NaN : new Date(value).getTime())

const two = (n: number) => String(n).padStart(2, '0')

/** An instant as the viewer's wall-clock time with its explicit offset ("2026-12-01T00:00:00+01:00"): what the server takes for a day edge. */
function withOffset(date: Date): string {
  const offset = -date.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  const abs = Math.abs(offset)
  const wall = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
  return `${wall}${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`
}

const startOfDay = (date: Date, plusDays = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + plusDays)

/**
 * The window to ask about: every local day the planned time touches, midnight to midnight, so a meeting that crosses
 * midnight reads both sides (AC-8.4). An end exactly at midnight touches no further day. `null` while the planned time
 * is not a usable one (a half-typed value, an end before the start, longer than the 3 h rule).
 */
function windowOf(start: string, end: string): { start: Date; end: Date; from: Date; to: Date } | null {
  const a = instantOf(start)
  const b = instantOf(end)
  if (Number.isNaN(a) || Number.isNaN(b) || b <= a || b - a > MAX_SLOT_MS) return null
  const first = new Date(a)
  const last = new Date(b - 1)
  return { start: first, end: new Date(b), from: startOfDay(first), to: startOfDay(last, 1) }
}

/**
 * One person's busy intervals as the server answered, or `null` (unknown) when the answer cannot be trusted. Only `start`
 * and `end` are ever copied out of an interval: whatever else a response carried is never rendered (AC-8.4).
 */
function knownOf(item: unknown): Known {
  if (typeof item !== 'object' || item === null) return null
  const { state, busy } = item as Record<string, unknown>
  // `known` is the contract of the plan; `busy` / `free` are accepted too, so a server worded that way is still read, not shown as unknown.
  if ((state !== 'known' && state !== 'busy' && state !== 'free') || !Array.isArray(busy)) return null
  const intervals: BusyInterval[] = []
  for (const entry of busy as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return null
    const { start, end } = entry as Record<string, unknown>
    if (typeof start !== 'string' || typeof end !== 'string') return null
    const from = new Date(start).getTime()
    const to = new Date(end).getTime()
    if (Number.isNaN(from) || Number.isNaN(to) || to <= from) return null
    intervals.push({ start, end })
  }
  return { busy: intervals }
}

/** Index of the answer by user. A person the answer leaves out, or names twice, is unknown (the first mention wins). */
function indexOf(answer: Availability): Map<string, Known> {
  const byUser = new Map<string, Known>()
  const body = answer as { items?: unknown; rows?: unknown }
  const items: unknown = body.items ?? body.rows
  if (!Array.isArray(items)) return byUser
  for (const item of items as unknown[]) {
    const userId = typeof item === 'object' && item !== null ? (item as { userId?: unknown }).userId : undefined
    if (typeof userId !== 'string' || byUser.has(userId)) continue
    byUser.set(userId, knownOf(item))
  }
  return byUser
}

/** Free, or busy with the intervals that touch the planned time (a busy hour elsewhere in the day does not make anyone busy). */
function verdictOf(known: Known, slot: { start: Date; end: Date }): Verdict {
  if (known === null) return { kind: 'unknown' }
  const overlapping = known.busy.filter(
    (interval) => new Date(interval.start).getTime() < slot.end.getTime() && new Date(interval.end).getTime() > slot.start.getTime(),
  )
  if (overlapping.length === 0) return { kind: 'free' }
  const times = overlapping.map((interval) => `${formatTime(interval.start)}–${formatTime(interval.end)}`).join(', ')
  return { kind: 'busy', times }
}

/**
 * The Availability card of the schedule form (design.md S1 §4, F3 §4; AC-8.4, AC-8.5). One row per Operai person, the
 * caller included: the name, a decorative strip of busy time (`aria-hidden`) and the verdict as text. It reads again,
 * debounced, when the planned time or the set of people changes; until the new answer arrives the rows say "Checking…"
 * rather than keep a verdict for another time. A colleague who cannot be read is "Availability unknown" (any reason, none
 * disclosed). A failed or refused read (a 429 included) is one warning for the whole card with Retry. Nothing here ever
 * blocks the form: busy and unknown people are information only. Only busy intervals reach this card, never what they are.
 */
export function AvailabilityCard({ start, end, people }: AvailabilityCardProps) {
  const t = strings.schedule.availability
  const slot = windowOf(start, end)
  const userIds = [...new Set(people.map((person) => person.userId))].slice(0, MAX_USER_IDS)

  // What a read is for: the window, the people, and the planned time itself (the verdicts are about that time, so a change of
  // start or end reads again even inside the same day, as the design says). Any change is a new key.
  const key =
    slot !== null && userIds.length > 0
      ? JSON.stringify([slot.from.toISOString(), slot.to.toISOString(), userIds, slot.start.toISOString(), slot.end.toISOString()])
      : null

  const [settledKey, setSettledKey] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<Result | null>(null)

  // The key holds still for the debounce before it is read. An unusable time asks for nothing and renders nothing.
  useEffect(() => {
    if (key === null) return
    const timer = setTimeout(() => setSettledKey(key), AVAILABILITY_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [key])

  useEffect(() => {
    if (settledKey === null) return
    const [from, to, ids] = JSON.parse(settledKey) as [string, string, string[], string, string]
    const controller = new AbortController()
    getAvailability({ from: withOffset(new Date(from)), to: withOffset(new Date(to)), userIds: ids }, { signal: controller.signal }).then(
      (answer) => {
        if (!controller.signal.aborted) setResult({ key: settledKey, attempt, outcome: { ok: true, byUser: indexOf(answer) } })
      },
      () => {
        if (!controller.signal.aborted) setResult({ key: settledKey, attempt, outcome: { ok: false } })
      },
    )
    return () => controller.abort()
  }, [settledKey, attempt])

  if (slot === null || userIds.length === 0) return null

  const current = result !== null && result.key === key && result.attempt === attempt ? result : null
  const outcome = current?.outcome ?? null
  const rows = people.filter((person, index) => people.findIndex((other) => other.userId === person.userId) === index)

  const verdicts = outcome !== null && outcome.ok ? rows.map((person) => verdictOf(outcome.byUser.get(person.userId) ?? null, slot)) : null
  const free = verdicts === null ? 0 : verdicts.filter((verdict) => verdict.kind === 'free').length
  // Announced only once an answer has settled for exactly what is on screen: never while typing, never a stale count.
  const summary = verdicts !== null ? t.summary(free, rows.length) : ''

  return (
    <Card title={t.title(formatDate(slot.start))} data-testid="meetings-schedule-availability">
      <div className="flex flex-col gap-3">
        <VisuallyHidden live data-testid="meetings-schedule-availability-summary">
          {summary}
        </VisuallyHidden>

        {outcome !== null && !outcome.ok ? (
          <Banner
            tone="warning"
            onRetry={() => setAttempt((count) => count + 1)}
            retryLabel={strings.common.retry}
            data-testid="meetings-schedule-availability-failed"
          >
            {t.failed}
          </Banner>
        ) : (
          <ul aria-label={t.title(formatDate(slot.start))} className="m-0 flex list-none flex-col gap-3 p-0">
            {rows.map((person, index) => {
              const verdict = verdicts?.[index] ?? null
              const known = outcome !== null && outcome.ok ? (outcome.byUser.get(person.userId) ?? null) : null
              return (
                <li
                  key={person.userId}
                  className="flex flex-col gap-1"
                  data-testid="meetings-schedule-availability-row"
                  data-user-id={person.userId}
                >
                  <span className="text-sm">{person.name}</span>
                  {verdict === null ? (
                    <>
                      <Skeleton height={12} />
                      <span className="text-sm text-soft" data-testid="meetings-schedule-availability-verdict">
                        {t.checking}
                      </span>
                    </>
                  ) : (
                    <>
                      {/* No strip for someone who could not be read: an empty bar would look like "free". */}
                      {known !== null && (
                        <AvailabilityStrip day={slot.start} busy={known.busy} slot={{ start: slot.start, end: slot.end }} />
                      )}
                      <span className="text-sm text-soft" data-testid="meetings-schedule-availability-verdict">
                        {verdict.kind === 'free' ? t.free : verdict.kind === 'busy' ? t.busy(verdict.times) : t.unknown}
                      </span>
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        <p className="field-hint m-0">{t.note}</p>
      </div>
    </Card>
  )
}

export default AvailabilityCard
