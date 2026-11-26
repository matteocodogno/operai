/**
 * The Schedule page (`/meetings/schedule`, `/meetings/m/$id/schedule`; specs/20261126-meeting-scheduling
 * design.md S1, F1 to F5, § Copy keys plan). One catalog for the three modes: a new scheduled meeting, "Add to
 * calendar" of an existing draft, and "Edit schedule". Title, format and language labels are NOT here: the page
 * shares them with `NewMeetingPage` (`strings.newMeeting`). The recording notice is NOT here either: its text comes
 * from the server's preflight, in the chosen language (AC-3.2), and is never written in the UI.
 */
const en = {
  heading: {
    new: 'Schedule meeting',
    edit: 'Edit schedule',
  },
  addToCalendar: 'Add to calendar',
  back: {
    meetings: 'Back to meetings',
    meeting: 'Back to meeting',
    host: (entity: string, title: string) => `Back to ${entity} · ${title}`,
  },
  details: {
    title: 'Details',
    linkedTo: 'Linked to',
    fromTask: 'From task',
    loadingHost: 'Looking up the linked record…',
    formatOnlineHint: 'A video-call link is added to the invitation.',
    languageHint: 'The invitation text follows this language.',
  },
  when: {
    title: 'When',
    starts: 'Starts',
    ends: 'Ends',
    duration: (d: string) => `Duration ${d}`,
    timeZone: (z: string) => `Times are in your time zone (${z}).`,
    endMoved: (t: string) => `Ends moved to ${t}`,
  },
  errors: {
    startRequired: 'Enter a start.',
    endRequired: 'Enter an end.',
    startPast: 'Choose a start in the future.',
    endBeforeStart: 'The end must be after the start.',
    tooLong: 'A meeting can last at most 3 hours.',
    email: 'Enter a valid email address.',
    emailNeeded: (n: string) => `Add an email address for ${n}, or remove them.`,
    nameRequired: 'Enter a name.',
    nameTooLong: 'Use at most 100 characters.',
    organisationTooLong: 'Use at most 100 characters.',
    alreadyAdded: 'This person is already on the list.',
    summaryCreate: 'Some fields need attention. Nothing was created.',
    summaryUpdate: 'Some fields need attention. Nothing was changed.',
    /** 429 `schedule_rate_limited`: `n` is the whole minutes to wait, rounded up (never the server `detail`). */
    rateLimited: (n: number) =>
      `You've made many scheduling changes in a short time. Try again in ${n} ${n === 1 ? 'minute' : 'minutes'}.`,
    /** The codes a scheduling request can answer that no other screen words (`lib/scheduleErrors.ts`). */
    codes: {
      meeting_cancelled: 'This meeting was cancelled, so nothing can be added or changed.',
      use_schedule: 'The title, time, format, language and people of a scheduled meeting change on the schedule page.',
      scheduled_host_locked: 'A scheduled meeting cannot be linked to another record or unlinked.',
      already_scheduled: 'This meeting is already in the calendar.',
      no_host: 'Only a meeting linked to a deal, company or project can be added to the calendar.',
      not_scheduled: 'This meeting is not in the calendar.',
      already_cancelled: 'This meeting was already cancelled.',
      schedule_in_progress: 'This meeting is being scheduled. Wait a moment, then try again.',
      idempotency_key_reused: 'This form was already used for different details. Reload the page and try again.',
      origin_task_not_found: 'That task was not found, or you cannot open it.',
      origin_task_host_mismatch: 'That task belongs to a different record than the one you are scheduling from.',
      activities_unavailable: 'Tasks cannot be checked right now. Nothing was created. Try again in a moment.',
      origin_task_without_parent: 'That task is not linked to a deal, company or project, so a meeting cannot be scheduled from it.',
    },
  },
  preflight: {
    loading: 'Checking the calendar…',
    failed: {
      title: "We can't check the calendar right now",
      body: 'Try again. You can schedule once the calendar has been checked.',
    },
  },
  participants: {
    title: 'Participants',
    listLabel: 'Participants of this meeting',
    count: (n: number, max: number) => `${n} of ${max}`,
    limit: 'A meeting can have at most 30 participants.',
    addColleague: 'Add a colleague',
    addContact: (company: string) => `Add a contact of ${company}`,
    addOther: 'Add someone else',
    you: 'You',
    organiser: 'Organiser',
    colleague: 'Colleague',
    external: 'External',
    contactsLoading: 'Loading contacts…',
    contactsFailed: "Contacts can't be loaded right now. You can still type an email address.",
    noContactsWithEmail: 'No contacts with an email address',
    name: 'Name',
    organisation: 'Organisation',
    email: 'Email',
    emailNeeded: 'Email needed',
    emailFor: (name: string) => `Email for ${name}`,
    add: 'Add',
    remove: (name: string) => `Remove ${name}`,
    added: (name: string) => `${name} added`,
    removed: (name: string) => `${name} removed`,
    empty: 'Nobody else is invited yet.',
  },
  availability: {
    title: (d: string) => `Availability on ${d}`,
    checking: 'Checking…',
    free: 'Free at that time',
    busy: (i: string) => `Busy at that time: ${i}`,
    unknown: 'Availability unknown',
    note: 'Only busy times are shown, never what the events are.',
    summary: (free: number, n: number) => `${free} of ${n} free at that time`,
    failed: "We can't read availability right now. You can still schedule.",
  },
  invitation: {
    title: 'Invitation',
    facts: {
      invitees: 'Invitees',
      notice: 'Recording notice',
      videoCall: 'Video call',
    },
    invitees: (n: number) =>
      n === 0
        ? 'Nobody else receives an invitation'
        : n === 1
          ? '1 person receives a Google Calendar invitation'
          : `${n} people receive a Google Calendar invitation`,
    videoCall: 'A video-call link is added',
    noVideoCall: 'No video-call link',
  },
  submit: {
    label: 'Schedule meeting',
    busy: 'Scheduling…',
  },
  save: {
    label: 'Save changes',
    busy: 'Saving…',
  },
  saved: {
    created: 'Meeting scheduled. Google Calendar sends the invitations.',
    updated: 'Schedule updated. Google sends the update to the invitees.',
  },
  failure: {
    tryAgain: 'Try again',
    unavailable: {
      title: 'The calendar could not be reached',
    },
    created: 'Nothing was created. What you entered is still here. Try again.',
    updated: 'Nothing was changed. What you entered is still here. Try again.',
    refused: {
      title: 'Google Calendar did not accept the event',
      body: 'Nothing was created. Check the email addresses and try again.',
      bodyUpdated: 'Nothing was changed. Check the email addresses and try again.',
    },
  },
  notAvailable: {
    title: "Calendar isn't available for your account",
    body: "Your Google account can't be used to schedule meetings from Operai. Ask an administrator, or schedule the meeting in Google Calendar.",
  },
  stale: 'This meeting changed in Google Calendar. Reload to see the latest version; what you typed will be lost.',
}

const it: typeof en = {
  heading: {
    new: 'Pianifica riunione',
    edit: 'Modifica pianificazione',
  },
  addToCalendar: 'Aggiungi al calendario',
  back: {
    meetings: 'Torna alle riunioni',
    meeting: 'Torna alla riunione',
    host: (entity, title) => `Torna a ${entity} · ${title}`,
  },
  details: {
    title: 'Dettagli',
    linkedTo: 'Collegata a',
    fromTask: "Dall'attività",
    loadingHost: 'Ricerca del record collegato…',
    formatOnlineHint: "All'invito viene aggiunto un link per la videochiamata.",
    languageHint: "Il testo dell'invito segue questa lingua.",
  },
  when: {
    title: 'Quando',
    starts: 'Inizio',
    ends: 'Fine',
    duration: (d) => `Durata ${d}`,
    timeZone: (z) => `Gli orari sono nel tuo fuso orario (${z}).`,
    endMoved: (t) => `La fine è stata spostata alle ${t}`,
  },
  errors: {
    startRequired: 'Inserisci un inizio.',
    endRequired: 'Inserisci una fine.',
    startPast: 'Scegli un inizio nel futuro.',
    endBeforeStart: "La fine deve essere dopo l'inizio.",
    tooLong: 'Una riunione può durare al massimo 3 ore.',
    email: 'Inserisci un indirizzo email valido.',
    emailNeeded: (n) => `Aggiungi un indirizzo email per ${n}, oppure rimuovi la persona.`,
    nameRequired: 'Inserisci un nome.',
    nameTooLong: 'Usa al massimo 100 caratteri.',
    organisationTooLong: 'Usa al massimo 100 caratteri.',
    alreadyAdded: "Questa persona è già nell'elenco.",
    summaryCreate: 'Alcuni campi richiedono attenzione. Non è stato creato nulla.',
    summaryUpdate: 'Alcuni campi richiedono attenzione. Non è stato modificato nulla.',
    rateLimited: (n) =>
      `Hai fatto molte modifiche alla pianificazione in poco tempo. Riprova tra ${n} ${n === 1 ? 'minuto' : 'minuti'}.`,
    codes: {
      meeting_cancelled: 'Questa riunione è stata annullata: non si può aggiungere né modificare nulla.',
      use_schedule: 'Titolo, orario, formato, lingua e persone di una riunione pianificata si cambiano dalla pagina della pianificazione.',
      scheduled_host_locked: 'Una riunione pianificata non si può collegare a un altro record né scollegare.',
      already_scheduled: 'Questa riunione è già nel calendario.',
      no_host: "Si può aggiungere al calendario solo una riunione collegata a una trattativa, un'azienda o un progetto.",
      not_scheduled: 'Questa riunione non è nel calendario.',
      already_cancelled: 'Questa riunione è già stata annullata.',
      schedule_in_progress: 'Questa riunione è in fase di pianificazione. Attendi un momento, poi riprova.',
      idempotency_key_reused: 'Questo modulo è già stato usato con dati diversi. Ricarica la pagina e riprova.',
      origin_task_not_found: "Quell'attività non è stata trovata, oppure non puoi aprirla.",
      origin_task_host_mismatch: "Quell'attività appartiene a un record diverso da quello da cui stai pianificando.",
      activities_unavailable: 'Al momento non è possibile controllare le attività. Non è stato creato nulla. Riprova tra un attimo.',
      origin_task_without_parent: "Quell'attività non è collegata a una trattativa, un'azienda o un progetto, quindi non si può pianificare una riunione da essa.",
    },
  },
  preflight: {
    loading: 'Controllo del calendario…',
    failed: {
      title: 'Al momento non riusciamo a controllare il calendario',
      body: 'Riprova. Potrai pianificare quando il calendario sarà stato controllato.',
    },
  },
  participants: {
    title: 'Partecipanti',
    listLabel: 'Partecipanti a questa riunione',
    count: (n, max) => `${n} di ${max}`,
    limit: 'Una riunione può avere al massimo 30 partecipanti.',
    addColleague: 'Aggiungi un collega',
    addContact: (company) => `Aggiungi un contatto di ${company}`,
    addOther: "Aggiungi un'altra persona",
    you: 'Tu',
    organiser: 'Organizzatore',
    colleague: 'Collega',
    external: 'Esterno',
    contactsLoading: 'Caricamento dei contatti…',
    contactsFailed: 'Al momento non è possibile caricare i contatti. Puoi comunque scrivere un indirizzo email.',
    noContactsWithEmail: 'Nessun contatto con un indirizzo email',
    name: 'Nome',
    organisation: 'Organizzazione',
    email: 'Email',
    emailNeeded: 'Email necessaria',
    emailFor: (name) => `Email di ${name}`,
    add: 'Aggiungi',
    remove: (name) => `Rimuovi ${name}`,
    added: (name) => `${name} aggiunto`,
    removed: (name) => `${name} rimosso`,
    empty: 'Non è ancora stato invitato nessun altro.',
  },
  availability: {
    title: (d) => `Disponibilità il ${d}`,
    checking: 'Controllo…',
    free: 'Libero in quel momento',
    busy: (i) => `Occupato in quel momento: ${i}`,
    unknown: 'Disponibilità non nota',
    note: 'Si vedono solo gli orari occupati, mai cosa sono gli eventi.',
    summary: (free, n) => `${free} su ${n} liberi in quel momento`,
    failed: 'Al momento non riusciamo a leggere la disponibilità. Puoi comunque pianificare.',
  },
  invitation: {
    title: 'Invito',
    facts: {
      invitees: 'Invitati',
      notice: 'Avviso di registrazione',
      videoCall: 'Videochiamata',
    },
    invitees: (n) =>
      n === 0
        ? 'Nessun altro riceve un invito'
        : n === 1
          ? '1 persona riceve un invito di Google Calendar'
          : `${n} persone ricevono un invito di Google Calendar`,
    videoCall: 'Viene aggiunto un link per la videochiamata',
    noVideoCall: 'Nessun link per la videochiamata',
  },
  submit: {
    label: 'Pianifica riunione',
    busy: 'Pianificazione…',
  },
  save: {
    label: 'Salva le modifiche',
    busy: 'Salvataggio…',
  },
  saved: {
    created: 'Riunione pianificata. Google Calendar invia gli inviti.',
    updated: "Pianificazione aggiornata. Google invia l'aggiornamento agli invitati.",
  },
  failure: {
    tryAgain: 'Riprova',
    unavailable: {
      title: 'Impossibile raggiungere il calendario',
    },
    created: 'Non è stato creato nulla. Quello che hai inserito è ancora qui. Riprova.',
    updated: 'Non è stato modificato nulla. Quello che hai inserito è ancora qui. Riprova.',
    refused: {
      title: "Google Calendar non ha accettato l'evento",
      body: 'Non è stato creato nulla. Controlla gli indirizzi email e riprova.',
      bodyUpdated: 'Non è stato modificato nulla. Controlla gli indirizzi email e riprova.',
    },
  },
  notAvailable: {
    title: 'Il calendario non è disponibile per il tuo account',
    body: 'Il tuo account Google non può essere usato per pianificare riunioni da Operai. Chiedi a un amministratore, oppure pianifica la riunione in Google Calendar.',
  },
  stale: "Questa riunione è cambiata in Google Calendar. Ricarica per vedere l'ultima versione; quello che hai scritto andrà perso.",
}

export const schedule = { en, it }
