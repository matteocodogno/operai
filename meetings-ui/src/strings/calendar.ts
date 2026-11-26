/**
 * The Calendar page (`/meetings/calendar`; specs/20261126-meeting-scheduling design.md S6, F11): the viewer's own
 * Google calendar with Operai meetings marked. Navigation and empty-state strings are separate keys per view rather
 * than a template over a noun, because "settimana" and "giorno" differ in gender.
 */
const en = {
  heading: 'Calendar',
  description: (z: string) =>
    `Your Google calendar, with Operai meetings marked. Times are in your time zone (${z}).`,
  scheduleHint: 'To schedule a meeting, start from a deal, company, project or task.',
  loading: 'Loading your calendar…',
  regionLabel: 'Calendar',
  controlsLabel: 'Calendar controls',
  view: {
    label: 'View',
    week: 'Week',
    day: 'Day',
  },
  nav: {
    previousWeek: 'Previous week',
    nextWeek: 'Next week',
    previousDay: 'Previous day',
    nextDay: 'Next day',
    today: 'Today',
  },
  /** The word beside today's day heading (text, not colour, marks the day). */
  dayToday: 'Today',
  allDay: 'All day',
  untitled: '(No title)',
  operaiMeeting: 'Operai meeting',
  event: {
    declined: 'Declined',
  },
  empty: {
    week: 'Nothing in your calendar this week',
    day: 'Nothing in your calendar today',
  },
  unavailable: {
    title: "Google Calendar can't be loaded right now",
    body: 'Showing only the meetings scheduled from Operai.',
  },
}

const it: typeof en = {
  heading: 'Calendario',
  description: (z) =>
    `Il tuo calendario Google, con le riunioni di Operai segnalate. Gli orari sono nel tuo fuso orario (${z}).`,
  scheduleHint: "Per pianificare una riunione, parti da una trattativa, un'azienda, un progetto o un'attività.",
  loading: 'Caricamento del tuo calendario…',
  regionLabel: 'Calendario',
  controlsLabel: 'Controlli del calendario',
  view: {
    label: 'Vista',
    week: 'Settimana',
    day: 'Giorno',
  },
  nav: {
    previousWeek: 'Settimana precedente',
    nextWeek: 'Settimana successiva',
    previousDay: 'Giorno precedente',
    nextDay: 'Giorno successivo',
    today: 'Oggi',
  },
  dayToday: 'Oggi',
  allDay: 'Tutto il giorno',
  untitled: '(Senza titolo)',
  operaiMeeting: 'Riunione Operai',
  event: {
    declined: 'Rifiutato',
  },
  empty: {
    week: 'Niente nel tuo calendario questa settimana',
    day: 'Niente nel tuo calendario oggi',
  },
  unavailable: {
    title: 'Impossibile caricare Google Calendar al momento',
    body: 'Sono mostrate solo le riunioni pianificate da Operai.',
  },
}

export const calendar = { en, it }
