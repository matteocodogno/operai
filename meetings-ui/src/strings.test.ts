import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { catalogGaps } from '@operai/ui'
import { describe, expect, it } from 'vitest'
import { en, it as italian, strings } from './strings'

const STRINGS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'strings')

describe('strings aggregate', () => {
  it('aggregates every file under src/strings/ (a namespace file nobody wired in would be invisible)', () => {
    const namespaces = readdirSync(STRINGS_DIR).map((file) => path.basename(file, '.ts'))
    expect(namespaces.length).toBeGreaterThan(0)
    expect(Object.keys(strings).sort()).toEqual([...namespaces].sort())
  })

  it('has a module for every area the later tasks fill in place (so none has to edit the aggregator)', () => {
    expect(Object.keys(strings)).toEqual(
      expect.arrayContaining([
        'ask',
        'audio',
        'calendar',
        'capture',
        'common',
        'consent',
        'editDetails',
        'erase',
        'host',
        'list',
        'meeting',
        'nav',
        'newMeeting',
        'participants',
        'schedule',
        'summaries',
        'templates',
        'text',
        'transcript',
        'upload',
      ]),
    )
  })
})

describe('strings catalogs (INC-24, INC-25)', () => {
  it('the Italian catalog has every English key, with the same shape', () => {
    expect(catalogGaps(en, italian)).toEqual([])
  })

  it('the Italian catalog is a translation, not a copy of the English', () => {
    expect(italian.nav.tabs.templates).not.toBe(en.nav.tabs.templates)
    expect(italian.nav.myHeading).not.toBe(en.nav.myHeading)
    expect(italian.common.permissionDenied.heading).not.toBe(en.common.permissionDenied.heading)
  })

  it('tests run with an English browser, so the selected catalog is English', () => {
    expect(strings).toBe(en)
  })
})

describe('the scheduling copy table (specs/20261126-meeting-scheduling design.md § Copy keys plan)', () => {
  /**
   * `[path, args, English, Italian]`: a function key is called with its own placeholders (`{d}`) so the result must
   * equal the table's sentence. The EN and IT texts are the table's, character for character.
   */
  const TABLE: [string, string[], string, string][] = [
    ['nav.tabs.calendar', [], 'Calendar', 'Calendario'],
    ['host.panel.schedule', [], 'Schedule meeting', 'Pianifica riunione'],
    ['schedule.heading.new', [], 'Schedule meeting', 'Pianifica riunione'],
    ['schedule.heading.edit', [], 'Edit schedule', 'Modifica pianificazione'],
    ['schedule.addToCalendar', [], 'Add to calendar', 'Aggiungi al calendario'],
    ['schedule.when.starts', [], 'Starts', 'Inizio'],
    ['schedule.when.ends', [], 'Ends', 'Fine'],
    ['schedule.when.duration', ['{d}'], 'Duration {d}', 'Durata {d}'],
    ['schedule.when.timeZone', ['{z}'], 'Times are in your time zone ({z}).', 'Gli orari sono nel tuo fuso orario ({z}).'],
    [
      'schedule.errors.rateLimited',
      ['2'],
      "You've made many scheduling changes in a short time. Try again in 2 minutes.",
      'Hai fatto molte modifiche alla pianificazione in poco tempo. Riprova tra 2 minuti.',
    ],
    ['schedule.errors.startPast', [], 'Choose a start in the future.', 'Scegli un inizio nel futuro.'],
    ['schedule.errors.endBeforeStart', [], 'The end must be after the start.', "La fine deve essere dopo l'inizio."],
    ['schedule.errors.tooLong', [], 'A meeting can last at most 3 hours.', 'Una riunione può durare al massimo 3 ore.'],
    ['schedule.errors.email', [], 'Enter a valid email address.', 'Inserisci un indirizzo email valido.'],
    ['schedule.errors.emailNeeded', ['{n}'], 'Add an email address for {n}, or remove them.', 'Aggiungi un indirizzo email per {n}, oppure rimuovi la persona.'],
    [
      'schedule.errors.codes.activities_unavailable',
      [],
      'Tasks cannot be checked right now. Nothing was created. Try again in a moment.',
      'Al momento non è possibile controllare le attività. Non è stato creato nulla. Riprova tra un attimo.',
    ],
    ['schedule.participants.addColleague', [], 'Add a colleague', 'Aggiungi un collega'],
    ['schedule.participants.addContact', ['{c}'], 'Add a contact of {c}', 'Aggiungi un contatto di {c}'],
    ['schedule.participants.addOther', [], 'Add someone else', "Aggiungi un'altra persona"],
    ['schedule.participants.you', [], 'You', 'Tu'],
    ['schedule.participants.organiser', [], 'Organiser', 'Organizzatore'],
    ['schedule.participants.noContactsWithEmail', [], 'No contacts with an email address', 'Nessun contatto con un indirizzo email'],
    ['schedule.availability.title', ['{d}'], 'Availability on {d}', 'Disponibilità il {d}'],
    ['schedule.availability.free', [], 'Free at that time', 'Libero in quel momento'],
    ['schedule.availability.busy', ['{i}'], 'Busy at that time: {i}', 'Occupato in quel momento: {i}'],
    ['schedule.availability.unknown', [], 'Availability unknown', 'Disponibilità non nota'],
    ['schedule.availability.note', [], 'Only busy times are shown, never what the events are.', 'Si vedono solo gli orari occupati, mai cosa sono gli eventi.'],
    ['schedule.availability.summary', ['{f}', '{n}'], '{f} of {n} free at that time', '{f} su {n} liberi in quel momento'],
    ['schedule.availability.failed', [], "We can't read availability right now. You can still schedule.", 'Al momento non riusciamo a leggere la disponibilità. Puoi comunque pianificare.'],
    ['schedule.invitation.title', [], 'Invitation', 'Invito'],
    ['schedule.invitation.invitees', ['{n}'], '{n} people receive a Google Calendar invitation', '{n} persone ricevono un invito di Google Calendar'],
    ['schedule.invitation.videoCall', [], 'A video-call link is added', 'Viene aggiunto un link per la videochiamata'],
    ['schedule.submit.label', [], 'Schedule meeting', 'Pianifica riunione'],
    ['schedule.submit.busy', [], 'Scheduling…', 'Pianificazione…'],
    ['schedule.save.label', [], 'Save changes', 'Salva le modifiche'],
    ['schedule.save.busy', [], 'Saving…', 'Salvataggio…'],
    ['schedule.saved.created', [], 'Meeting scheduled. Google Calendar sends the invitations.', 'Riunione pianificata. Google Calendar invia gli inviti.'],
    ['schedule.saved.updated', [], 'Schedule updated. Google sends the update to the invitees.', "Pianificazione aggiornata. Google invia l'aggiornamento agli invitati."],
    ['schedule.failure.unavailable.title', [], 'The calendar could not be reached', 'Impossibile raggiungere il calendario'],
    ['schedule.failure.created', [], 'Nothing was created. What you entered is still here. Try again.', 'Non è stato creato nulla. Quello che hai inserito è ancora qui. Riprova.'],
    ['schedule.failure.updated', [], 'Nothing was changed. What you entered is still here. Try again.', 'Non è stato modificato nulla. Quello che hai inserito è ancora qui. Riprova.'],
    ['schedule.failure.refused.title', [], 'Google Calendar did not accept the event', "Google Calendar non ha accettato l'evento"],
    ['schedule.failure.refused.body', [], 'Nothing was created. Check the email addresses and try again.', 'Non è stato creato nulla. Controlla gli indirizzi email e riprova.'],
    ['schedule.notAvailable.title', [], "Calendar isn't available for your account", 'Il calendario non è disponibile per il tuo account'],
    ['schedule.notAvailable.body', [], "Your Google account can't be used to schedule meetings from Operai. Ask an administrator, or schedule the meeting in Google Calendar.", 'Il tuo account Google non può essere usato per pianificare riunioni da Operai. Chiedi a un amministratore, oppure pianifica la riunione in Google Calendar.'],
    ['schedule.stale', [], 'This meeting changed in Google Calendar. Reload to see the latest version; what you typed will be lost.', "Questa riunione è cambiata in Google Calendar. Ricarica per vedere l'ultima versione; quello che hai scritto andrà perso."],
    ['meeting.scheduled', [], 'Scheduled', 'Pianificata'],
    ['meeting.status.cancelled', [], 'Cancelled', 'Annullata'],
    ['meeting.details.plannedTime', [], 'Planned time', 'Orario previsto'],
    ['meeting.details.calendar', [], 'Calendar', 'Calendario'],
    ['meeting.details.calendarEvent', ['{n}'], 'Google Calendar event, organised by {n}', 'Evento di Google Calendar, organizzato da {n}'],
    ['meeting.details.eventDetached', [], 'The event no longer follows this meeting.', "L'evento non segue più questa riunione."],
    ['meeting.details.eventCancelled', [], 'Event cancelled', 'Evento annullato'],
    ['meeting.cancelledBanner', [], 'This meeting was cancelled. Nothing can be recorded or changed. The creator can delete it.', "Questa riunione è stata annullata. Non si può registrare né modificare nulla. Chi l'ha creata può eliminarla."],
    ['meeting.cancel.action', [], 'Cancel meeting', 'Annulla riunione'],
    ['meeting.cancel.title', [], 'Cancel this meeting?', 'Annullare questa riunione?'],
    ['meeting.cancel.body', [], 'The calendar event is cancelled and Google tells the invitees. The meeting stays here, read-only, until you delete it.', "L'evento in calendario viene annullato e Google avvisa gli invitati. La riunione resta qui, in sola lettura, finché non la elimini."],
    ['meeting.cancel.keep', [], 'Keep meeting', 'Mantieni la riunione'],
    ['meeting.cancel.saved', [], 'Meeting cancelled. Google told the invitees.', 'Riunione annullata. Google ha avvisato gli invitati.'],
    ['meeting.cancel.failed', [], 'The calendar could not be reached. The meeting was not cancelled. Try again.', 'Impossibile raggiungere il calendario. La riunione non è stata annullata. Riprova.'],
    ['meeting.delete.calendarLine', [], 'Its calendar event is cancelled and Google tells the invitees.', 'Il suo evento in calendario viene annullato e Google avvisa gli invitati.'],
    ['meeting.delete.calendarFailed', [], 'Nothing was deleted. The calendar could not be reached. Try again.', 'Non è stato eliminato nulla. Impossibile raggiungere il calendario. Riprova.'],
    ['participants.answer.prefix', [], 'Answer:', 'Risposta:'],
    ['participants.answer.accepted', [], 'Accepted', 'Accettato'],
    ['participants.answer.declined', [], 'Declined', 'Rifiutato'],
    ['participants.answer.tentative', [], 'Maybe', 'Forse'],
    ['participants.answer.none', [], 'No answer', 'Nessuna risposta'],
    ['calendar.event.declined', [], 'Declined', 'Rifiutato'],
    ['participants.answersUpdated', ['{r}'], 'Answers updated {r}', 'Risposte aggiornate {r}'],
    ['participants.googleInviteesNote', [], 'Invitees changed in Google Calendar are not added here.', 'Gli invitati modificati in Google Calendar non vengono aggiunti qui.'],
    ['participants.email', [], 'Email', 'Email'],
    ['host.panel.companyHint', [], "Meetings of this company's deals are listed on each deal.", 'Le riunioni delle trattative di questa azienda sono elencate su ciascuna trattativa.'],
    ['calendar.heading', [], 'Calendar', 'Calendario'],
    ['calendar.description', ['{z}'], 'Your Google calendar, with Operai meetings marked. Times are in your time zone ({z}).', 'Il tuo calendario Google, con le riunioni di Operai segnalate. Gli orari sono nel tuo fuso orario ({z}).'],
    ['calendar.scheduleHint', [], 'To schedule a meeting, start from a deal, company, project or task.', "Per pianificare una riunione, parti da una trattativa, un'azienda, un progetto o un'attività."],
    ['calendar.view.week', [], 'Week', 'Settimana'],
    ['calendar.view.day', [], 'Day', 'Giorno'],
    ['calendar.nav.previousWeek', [], 'Previous week', 'Settimana precedente'],
    ['calendar.nav.nextWeek', [], 'Next week', 'Settimana successiva'],
    ['calendar.nav.previousDay', [], 'Previous day', 'Giorno precedente'],
    ['calendar.nav.nextDay', [], 'Next day', 'Giorno successivo'],
    ['calendar.nav.today', [], 'Today', 'Oggi'],
    ['calendar.operaiMeeting', [], 'Operai meeting', 'Riunione Operai'],
    ['calendar.empty.week', [], 'Nothing in your calendar this week', 'Niente nel tuo calendario questa settimana'],
    ['calendar.empty.day', [], 'Nothing in your calendar today', 'Niente nel tuo calendario oggi'],
    ['calendar.unavailable.title', [], "Google Calendar can't be loaded right now", 'Impossibile caricare Google Calendar al momento'],
    ['calendar.unavailable.body', [], 'Showing only the meetings scheduled from Operai.', 'Sono mostrate solo le riunioni pianificate da Operai.'],
  ]

  const resolve = (catalog: unknown, path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], catalog)

  const read = (catalog: unknown, path: string, args: string[]): unknown => {
    const value = resolve(catalog, path)
    return typeof value === 'function' ? (value as (...a: unknown[]) => unknown)(...args) : value
  }

  it.each(TABLE)('%s has the design text in English and Italian', (path, args, english, translation) => {
    expect(read(en, path, args)).toBe(english)
    expect(read(italian, path, args)).toBe(translation)
  })

  it('the host panel empty text names the entity, both languages (the Italian keeps the file\'s "elemento (entity)" form)', () => {
    expect(en.host.panel.empty.body('{e}')).toBe('Meetings started or scheduled from this {e} appear here.')
    expect(italian.host.panel.empty.body('{e}')).toContain('{e}')
    expect(italian.host.panel.empty.body('{e}')).toContain('pianificate')
  })

  it('the invitee count reads right for none, one and many', () => {
    expect(en.schedule.invitation.invitees(1)).toBe('1 person receives a Google Calendar invitation')
    expect(en.schedule.invitation.invitees(3)).toBe('3 people receive a Google Calendar invitation')
    expect(en.schedule.invitation.invitees(0)).not.toMatch(/^0/)
    expect(italian.schedule.invitation.invitees(1)).toBe('1 persona riceve un invito di Google Calendar')
    expect(italian.schedule.invitation.invitees(0)).not.toMatch(/^0/)
  })
})
