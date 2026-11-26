/**
 * T61 — The Calendar page journeys (specs/20261126-meeting-scheduling: AC-8.1, AC-8.2, AC-8.3, AC-8.6, AC-8.7), through the real
 * assembled shell and meetings-ui against meetings-api on the FAKE calendar provider.
 *
 *  1. "My calendar" is in the user menu, right after "My meetings", for a holder of `meetings:access` only; a person without the
 *     grant has "My meetings" and no "My calendar" (AC-8.1).
 *  2. Keyboard paging: Previous / Today / Next and Week / Day are real buttons in tab order, Enter pages, the period label and
 *     the URL follow, and the grid is a focusable, named region after them (AC-8.1). Nothing on the page creates an event (AC-8.7).
 *  3. An Operai meeting the viewer can open is marked in the grid, with a link to the meeting and one to its host (AC-8.2, AC-8.3).
 *  4. Google unavailable (AC-8.6): the warning banner with Retry, and the viewer's scheduled Operai meetings from Operai's own
 *     database in the same grid. Google's side is the stand-in `stubGoogleUnavailable` (helpers/schedulingFixtures.ts): the fake
 *     calendar lives in meetings-api's memory and cannot be told to fail from this process; the server's own fallback is covered
 *     by meetings-api's events route tests.
 *
 * ═══ HOW THE OWNER RUNS IT (an owner step: shared Postgres :5435 and 1Password secrets) ════════════════════════════════════
 * The same stack as meetings-scheduling.spec.ts, whose header lists it (meetings-api with MEETINGS_CALENDAR=on,
 * MEETINGS_CALENDAR_PROVIDER=fake and MEETINGS_CALENDAR_DOMAINS containing operai.test; the auth SERVICE_CLIENTS entry of
 * meetings-api; crm-api; the built shell with the meetings-ui remote). This file runs in the default Playwright project (its name
 * does not match meetings-*.spec.ts); it needs no microphone.
 *  run:  cd shell && pnpm e2e meetings-scheduling.spec.ts calendar-page.spec.ts
 *  list: cd shell && pnpm exec playwright test --list e2e/meetings-scheduling.spec.ts e2e/calendar-page.spec.ts   (no service needed)
 * The beforeAll checks the stack (`assertCalendarStack`) and fails naming what is missing. The journeys read the real fake
 * calendar of their own users: they never see anyone else's events.
 */
import { expect, test, type Page } from '@playwright/test'
import {
  activitiesAdmin,
  cleanupPeople,
  createCompanyViaApi,
  createDealViaApi,
  newRunId,
  personContext,
  seedPerson,
  type DealRow,
  type Person,
} from './helpers/activitiesFixtures'
import { deleteMeetingQuietly, seedPerson as seedMeetingsPerson, type Person as MeetingsPerson } from './helpers/meetingsFixtures'
import { assertCalendarStack, futureSlot, scheduleViaApi, stubGoogleUnavailable, toDateParam } from './helpers/schedulingFixtures'

const runId = newRunId()

/** The Monday of the week containing `day` (the Calendar page's week starts on Monday). */
const mondayOf = (day: Date): Date => {
  const monday = new Date(day.getFullYear(), day.getMonth(), day.getDate())
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  return monday
}
const addDays = (day: Date, n: number): Date => {
  const next = new Date(day)
  next.setDate(next.getDate() + n)
  return next
}

async function openCalendar(page: Page, search = ''): Promise<void> {
  await page.goto(`/meetings/calendar${search}`)
  await expect(page.getByTestId('meetings-calendar-page')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('heading', { name: 'Calendar', level: 2 })).toBeVisible()
  await expect(page.getByTestId('calendar-grid')).toBeVisible({ timeout: 30_000 })
}

test.describe.configure({ mode: 'serial' })

test.describe('specs/20261126-meeting-scheduling T61: the Calendar page', () => {
  let holder: Person
  let noGrant: MeetingsPerson
  let deal: DealRow
  let dealTitle = ''
  const meetings: string[] = []

  test.beforeAll(async () => {
    holder = await seedPerson('cal-holder', 'sales', runId)
    noGrant = await seedMeetingsPerson('cal-nogrant', 'no-grant', runId)
    await assertCalendarStack(holder)
    const admin = await activitiesAdmin()
    dealTitle = `Calendar deal ${runId}`
    const company = await createCompanyViaApi(admin, `${dealTitle} Co`)
    deal = await createDealViaApi(admin, company.id, dealTitle)
  })

  test.afterAll(async () => {
    for (const id of meetings.splice(0)) await deleteMeetingQuietly(holder, id)
    await cleanupPeople(runId)
  })

  test('"My calendar" is in the user menu after "My meetings" for a meetings:access holder only (AC-8.1)', async ({ browser }) => {
    const holderCtx = await personContext(browser, holder)
    const page = await holderCtx.newPage()
    await page.goto('/')
    await page.getByRole('button', { name: holder.name }).click()
    const items = page.getByRole('menuitem')
    await expect(page.getByRole('menuitem', { name: 'My meetings' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'My calendar' })).toBeVisible()
    // Right after "My meetings": the menu's own order is part of the design.
    const names = (await items.allInnerTexts()).map((text) => text.trim())
    expect(names.indexOf('My calendar')).toBe(names.indexOf('My meetings') + 1)
    await page.getByRole('menuitem', { name: 'My calendar' }).click()
    await expect(page).toHaveURL(/\/meetings\/calendar/)
    await expect(page.getByRole('heading', { name: 'Calendar', level: 2 })).toBeVisible({ timeout: 30_000 })
    await holderCtx.close()

    // A person without meetings:access still has My meetings (AC-10.5 of the meetings spec) and no My calendar.
    const otherCtx = await personContext(browser, noGrant)
    const other = await otherCtx.newPage()
    await other.goto('/')
    await other.getByRole('button', { name: noGrant.name }).click()
    await expect(other.getByRole('menuitem', { name: 'My meetings' })).toBeVisible()
    await expect(other.getByRole('menuitem', { name: 'My calendar' })).toHaveCount(0)
    await otherCtx.close()
  })

  test('keyboard paging: Previous / Today / Next and Week / Day, the label and the URL follow; the grid is a focusable region (AC-8.1, AC-8.7)', async ({
    browser,
  }) => {
    const ctx = await personContext(browser, holder)
    const page = await ctx.newPage()
    await openCalendar(page)
    const label = page.getByTestId('calendar-period')
    const thisWeek = (await label.innerText()).trim()
    const monday = mondayOf(new Date())

    // Tab order inside the toolbar: Previous week, Today, Next week.
    await page.getByRole('button', { name: 'Previous week' }).focus()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Today' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Next week' })).toBeFocused()

    // Enter pages forward: the URL carries the Monday of next week, the label changes.
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`date=${toDateParam(addDays(monday, 7))}`))
    await expect(label).not.toHaveText(thisWeek)
    const nextWeek = (await label.innerText()).trim()

    // And back with Previous week (Space works on a button too), then Today clears the date.
    await page.getByRole('button', { name: 'Previous week' }).focus()
    await page.keyboard.press('Space')
    await expect(page).toHaveURL(new RegExp(`date=${toDateParam(monday)}`))
    await expect(label).toHaveText(thisWeek)
    await page.getByRole('button', { name: 'Next week' }).focus()
    await page.keyboard.press('Enter')
    await expect(label).toHaveText(nextWeek)
    await page.getByRole('button', { name: 'Today' }).focus()
    await page.keyboard.press('Enter')
    await expect(label).toHaveText(thisWeek)
    await expect(page).not.toHaveURL(/date=/)

    // The view buttons: Week is pressed; Day (Enter) switches, and the paging buttons are renamed by view.
    const week = page.getByRole('button', { name: 'Week', exact: true })
    const day = page.getByRole('button', { name: 'Day', exact: true })
    await expect(week).toHaveAttribute('aria-pressed', 'true')
    await day.focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/view=day/)
    await expect(day).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('calendar-day')).toHaveCount(1)
    await page.getByRole('button', { name: 'Next day' }).focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`date=${toDateParam(addDays(new Date(), 1))}`))

    // After the toolbar the next stop is the grid: a named, focusable region (so the keyboard can scroll it).
    await page.getByRole('button', { name: 'Day', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('region', { name: 'Calendar' })).toBeFocused()

    // Read only: nothing on the page creates an event (AC-8.7).
    await expect(page.getByTestId('meetings-calendar-page').getByRole('button', { name: /create|new event|add event|schedule/i })).toHaveCount(0)
    await expect(page.getByTestId('meetings-calendar-page').getByRole('link', { name: /create|new event|add event|schedule meeting/i })).toHaveCount(0)
    await expect(page.getByTestId('calendar-schedule-hint')).toContainText('start from a deal, company, project or task')
    await ctx.close()
  })

  test('an Operai meeting of the viewer is marked in the grid, with a link to it and one to its host (AC-8.2, AC-8.3)', async ({ browser }) => {
    test.setTimeout(90_000)
    const title = `Calendar meeting ${runId}`
    const slot = futureSlot(2, 10)
    const meeting = await scheduleViaApi(holder, { host: { app: 'crm', entityType: 'deal', entityId: deal.id }, title, slot })
    meetings.push(meeting.id)

    const ctx = await personContext(browser, holder)
    const page = await ctx.newPage()
    await openCalendar(page, `?view=day&date=${toDateParam(slot.start)}`)
    const event = page.locator(`[data-testid="calendar-event"][data-operai="true"]`).filter({ hasText: title })
    await expect(event).toBeVisible({ timeout: 30_000 })
    await expect(event).toContainText('Operai meeting')
    await expect(event.getByRole('link', { name: title })).toHaveAttribute('href', `/my-meetings/m/${meeting.id}`)
    await expect(event.getByRole('link', { name: `Deal · ${dealTitle}` })).toBeVisible()

    // Following the title reaches the meeting page.
    await event.getByRole('link', { name: title }).click()
    await expect(page).toHaveURL(new RegExp(`/my-meetings/m/${meeting.id}`))
    await expect(page.getByRole('heading', { name: title })).toBeVisible({ timeout: 30_000 })
    await ctx.close()
  })

  test('Google unavailable: the warning with Retry, and the scheduled Operai meetings from Operai itself (AC-8.6)', async ({ browser }) => {
    const title = `Fallback meeting ${runId}`
    const slot = futureSlot(2, 14)
    const meeting = await scheduleViaApi(holder, { host: { app: 'crm', entityType: 'deal', entityId: deal.id }, title, slot })
    meetings.push(meeting.id)

    const ctx = await personContext(browser, holder)
    const page = await ctx.newPage()
    const lift = await stubGoogleUnavailable(page)
    await openCalendar(page, `?view=day&date=${toDateParam(slot.start)}`)

    const banner = page.getByTestId('calendar-unavailable')
    await expect(banner).toBeVisible({ timeout: 30_000 })
    await expect(banner).toContainText("Google Calendar can't be loaded right now")
    await expect(banner).toContainText('Showing only the meetings scheduled from Operai.')
    // The fallback grid: the same event markup, the Operai mark and the links intact.
    const event = page.locator(`[data-testid="calendar-event"][data-operai="true"]`).filter({ hasText: title })
    await expect(event).toBeVisible()
    await expect(event).toContainText('Operai meeting')
    await expect(event.getByRole('link', { name: title })).toHaveAttribute('href', `/my-meetings/m/${meeting.id}`)

    // Retry reads again; with Google back, the banner goes and the event is Google's own answer.
    await lift()
    await banner.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByTestId('calendar-unavailable')).toHaveCount(0, { timeout: 30_000 })
    await expect(page.locator(`[data-testid="calendar-event"][data-operai="true"]`).filter({ hasText: title })).toBeVisible()
    await ctx.close()
  })
})
