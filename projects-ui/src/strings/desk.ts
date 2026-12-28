/** The service desk of a project: the Desk card, its status and its default assignee (specs/20261221-service-desk, design S1 to S4, F1 to F4, F9). */
const en = {
  title: 'Service desk',
  loading: 'Loading the service desk…',
  none: {
    title: 'No service desk yet',
    body: "A service desk lets the client's people send requests to this project as tickets.",
    reader: 'Ask someone who manages this project to activate one.',
    closed: 'This project is closed or cancelled, so a service desk cannot be activated.',
  },
  activate: 'Activate service desk',
  status: {
    title: 'Status',
    active: 'Active',
    inactive: 'Deactivated',
    activeNote: (date: string) => `Active since ${date}.`,
    inactiveNote: (date: string) =>
      `Deactivated on ${date}. Its tickets stay on the project and its list is kept. Guests cannot be added until it is reactivated.`,
    closedActiveNote:
      'This project is closed or cancelled. The desk can only be deactivated: its guests and default assignee cannot be changed.',
    closedInactiveNote: 'This project is closed or cancelled. The desk cannot be changed or reactivated.',
  },
  closed: {
    announce: 'This project is closed or cancelled. The desk is now read-only, except for deactivating it.',
  },
  deactivate: 'Deactivate',
  reactivate: 'Reactivate',
  deactivateDialog: {
    title: 'Deactivate the service desk?',
    body: 'Its tickets stay on the project, unchanged, and its list of guests is kept. You can reactivate it at any time.',
    closedBody:
      'Its tickets stay on the project, unchanged, and its list of guests is kept. While the project is closed or cancelled you cannot reactivate it.',
    confirm: 'Deactivate',
    cancel: 'Keep it active',
    busy: 'Deactivating…',
  },
  reactivateDialog: {
    title: 'Reactivate the service desk?',
    body: 'The same list of guests applies again.',
    confirm: 'Reactivate',
    cancel: 'Keep it deactivated',
    busy: 'Reactivating…',
  },
  assignee: {
    title: 'Default assignee',
    hint: 'Every ticket a guest or an application opens is assigned to this person.',
    change: 'Change',
    changeFor: 'Change default assignee',
    off: {
      title: (name: string) => `${name} is no longer on the project`,
      body: 'The desk keeps them as its default assignee until you choose another person.',
      bodyReader:
        'The desk keeps them as its default assignee until someone who manages the project chooses another person.',
      bodyClosed:
        'The desk keeps them as its default assignee. It cannot be changed while the project is closed or cancelled.',
      action: 'Choose another person',
    },
    unknown: {
      title: (name: string) => `Could not check whether ${name} is on the project`,
      body: 'The people on the project could not be read just now.',
    },
  },
  changeDialog: {
    title: 'Change default assignee',
    submit: 'Save',
    busy: 'Saving…',
    hint: 'Tickets already open keep their assignee.',
    current: (name: string) => `Currently ${name}, who is no longer on the project.`,
  },
  activateDialog: {
    title: 'Activate the service desk',
    intro: "Choose who receives the desk's tickets. You add the guests next.",
    submit: 'Activate',
    busy: 'Activating…',
  },
  picker: {
    label: 'Default assignee',
    hint: 'The person every ticket a guest or an application opens is assigned to.',
    choose: 'Choose…',
    nobody: 'Nobody is on this project yet. Add the project manager or team members first.',
    incomplete: 'Some team members could not be loaded, so this list may be missing people.',
  },
  guests: {
    title: 'Guests',
    count: (n: number) => (n === 1 ? '1 guest' : `${n} guests`),
    empty: {
      manager: { title: 'No guests yet', body: "Add the email addresses of the client's people." },
      reader: { title: 'No guests on the list', body: 'Someone who manages this project can add them.' },
      closed: {
        title: 'No guests on the list',
        body: 'Guests cannot be added while the project is closed or cancelled.',
      },
    },
    add: 'Add guest',
    addInactive: 'Reactivate the service desk to add guests.',
    removeShort: 'Remove',
    remove: (label: string) => `Remove ${label}`,
    showAll: (n: number) => `Show all (${n})`,
    showFewer: 'Show fewer',
    listLabel: (n: number) => `Guests on the list, ${n}`,
  },
  addDialog: {
    title: 'Add a guest',
    submit: 'Add guest',
    busy: 'Adding…',
    email: 'Email address',
    emailHint: 'The address of someone at the client, outside wellD.',
    name: 'Name',
    nameHint: 'Optional. Shown to your colleagues instead of the address.',
    errors: {
      invalid: 'Enter a valid email address.',
      nameTooLong: 'The name can have at most 120 characters.',
      domain: 'This address belongs to a domain whose people sign in to Operai. A guest must be someone outside wellD.',
      listed: 'This address is already on the list.',
      inactive: 'The service desk is deactivated. Reactivate it to add guests.',
    },
  },
  removeDialog: {
    title: (label: string) => `Remove ${label}?`,
    body: 'Their tickets stay on the project, unchanged. You can add the address again.',
    confirm: 'Remove guest',
    cancel: 'Keep on the list',
    busy: 'Removing…',
  },
  errors: {
    teamsUnavailable:
      'The people on the project could not be checked right now. Nothing was changed. Try again in a moment.',
    notOnProject: 'This person is not on the project.',
    projectClosed: 'This project is closed or cancelled, so a service desk cannot be activated.',
    projectClosedChange:
      'This project was closed or cancelled, so this change was not made. The desk can now only be deactivated.',
    forbidden: 'You can no longer manage this project. Reload to see what you may do.',
    exists: 'The service desk was already activated. It is shown now.',
  },
  saved: {
    activated: 'Service desk activated.',
    deactivated: 'Service desk deactivated.',
    reactivated: 'Service desk reactivated.',
    assignee: 'Default assignee changed.',
    guestAdded: 'Guest added.',
    guestRemoved: 'Guest removed.',
  },
}

const it: typeof en = {
  title: 'Service desk',
  loading: 'Caricamento del service desk…',
  none: {
    title: 'Nessun service desk',
    body: 'Un service desk permette alle persone del cliente di inviare richieste a questo progetto come ticket.',
    reader: 'Chiedi a chi gestisce questo progetto di attivarne uno.',
    closed: 'Questo progetto è chiuso o annullato: non si può attivare un service desk.',
  },
  activate: 'Attiva service desk',
  status: {
    title: 'Stato',
    active: 'Attivo',
    inactive: 'Disattivato',
    activeNote: (date: string) => `Attivo dal ${date}.`,
    inactiveNote: (date: string) =>
      `Disattivato il ${date}. I suoi ticket restano sul progetto e la sua lista è conservata. Non si possono aggiungere ospiti finché non viene riattivato.`,
    closedActiveNote:
      'Questo progetto è chiuso o annullato. Il desk può solo essere disattivato: gli ospiti e l’assegnatario predefinito non si possono modificare.',
    closedInactiveNote: 'Questo progetto è chiuso o annullato. Il desk non si può modificare né riattivare.',
  },
  closed: {
    announce: 'Questo progetto è chiuso o annullato. Il desk ora è in sola lettura, tranne la disattivazione.',
  },
  deactivate: 'Disattiva',
  reactivate: 'Riattiva',
  deactivateDialog: {
    title: 'Disattivare il service desk?',
    body: 'I suoi ticket restano sul progetto, invariati, e la lista degli ospiti è conservata. Puoi riattivarlo in qualsiasi momento.',
    closedBody:
      'I suoi ticket restano sul progetto, invariati, e la lista degli ospiti è conservata. Finché il progetto è chiuso o annullato non potrai riattivarlo.',
    confirm: 'Disattiva',
    cancel: 'Lascia attivo',
    busy: 'Disattivazione…',
  },
  reactivateDialog: {
    title: 'Riattivare il service desk?',
    body: 'Si applica di nuovo la stessa lista di ospiti.',
    confirm: 'Riattiva',
    cancel: 'Lascia disattivato',
    busy: 'Riattivazione…',
  },
  assignee: {
    title: 'Assegnatario predefinito',
    hint: 'Ogni ticket aperto da un ospite o da un’applicazione è assegnato a questa persona.',
    change: 'Cambia',
    changeFor: 'Cambia l’assegnatario predefinito',
    off: {
      title: (name: string) => `${name} non è più sul progetto`,
      body: 'Il desk li mantiene come assegnatario predefinito finché non scegli un’altra persona.',
      bodyReader:
        'Il desk li mantiene come assegnatario predefinito finché chi gestisce il progetto non sceglie un’altra persona.',
      bodyClosed:
        'Il desk li mantiene come assegnatario predefinito. Non si può cambiare finché il progetto è chiuso o annullato.',
      action: 'Scegli un’altra persona',
    },
    unknown: {
      title: (name: string) => `Impossibile verificare se ${name} è sul progetto`,
      body: 'Le persone del progetto non si sono potute leggere in questo momento.',
    },
  },
  changeDialog: {
    title: 'Cambia l’assegnatario predefinito',
    submit: 'Salva',
    busy: 'Salvataggio…',
    hint: 'I ticket già aperti mantengono il loro assegnatario.',
    current: (name: string) => `Attualmente ${name}, che non è più sul progetto.`,
  },
  activateDialog: {
    title: 'Attiva il service desk',
    intro: 'Scegli chi riceve i ticket del desk. Poi aggiungi gli ospiti.',
    submit: 'Attiva',
    busy: 'Attivazione…',
  },
  picker: {
    label: 'Assegnatario predefinito',
    hint: 'La persona a cui è assegnato ogni ticket aperto da un ospite o da un’applicazione.',
    choose: 'Scegli…',
    nobody: 'Nessuno è ancora sul progetto. Aggiungi prima il project manager o i membri del team.',
    incomplete: 'Alcuni membri del team non si sono potuti caricare: l’elenco potrebbe non essere completo.',
  },
  guests: {
    title: 'Ospiti',
    count: (n: number) => (n === 1 ? '1 ospite' : `${n} ospiti`),
    empty: {
      manager: {
        title: 'Ancora nessun ospite',
        body: 'Aggiungi gli indirizzi email delle persone del cliente.',
      },
      reader: { title: 'Nessun ospite nella lista', body: 'Può aggiungerli chi gestisce questo progetto.' },
      closed: {
        title: 'Nessun ospite nella lista',
        body: 'Non si possono aggiungere ospiti finché il progetto è chiuso o annullato.',
      },
    },
    add: 'Aggiungi ospite',
    addInactive: 'Riattiva il service desk per aggiungere ospiti.',
    removeShort: 'Rimuovi',
    remove: (label: string) => `Rimuovi ${label}`,
    showAll: (n: number) => `Mostra tutti (${n})`,
    showFewer: 'Mostra meno',
    listLabel: (n: number) => `Ospiti nella lista, ${n}`,
  },
  addDialog: {
    title: 'Aggiungi un ospite',
    submit: 'Aggiungi ospite',
    busy: 'Aggiunta…',
    email: 'Indirizzo email',
    emailHint: 'L’indirizzo di una persona del cliente, esterna a wellD.',
    name: 'Nome',
    nameHint: 'Facoltativo. Mostrato ai colleghi al posto dell’indirizzo.',
    errors: {
      invalid: 'Inserisci un indirizzo email valido.',
      nameTooLong: 'Il nome può avere al massimo 120 caratteri.',
      domain:
        'Questo indirizzo appartiene a un dominio le cui persone accedono a Operai. Un ospite deve essere una persona esterna a wellD.',
      listed: 'Questo indirizzo è già nella lista.',
      inactive: 'Il service desk è disattivato. Riattivalo per aggiungere ospiti.',
    },
  },
  removeDialog: {
    title: (label: string) => `Rimuovere ${label}?`,
    body: 'I loro ticket restano sul progetto, invariati. Puoi aggiungere di nuovo l’indirizzo.',
    confirm: 'Rimuovi ospite',
    cancel: 'Lascia nella lista',
    busy: 'Rimozione…',
  },
  errors: {
    teamsUnavailable:
      'Le persone del progetto non si possono verificare in questo momento. Non è stato modificato nulla. Riprova tra poco.',
    notOnProject: 'Questa persona non è sul progetto.',
    projectClosed: 'Questo progetto è chiuso o annullato: non si può attivare un service desk.',
    projectClosedChange:
      'Questo progetto è stato chiuso o annullato, quindi la modifica non è stata fatta. Il desk ora può solo essere disattivato.',
    forbidden: 'Non puoi più gestire questo progetto. Ricarica per vedere cosa puoi fare.',
    exists: 'Il service desk era già stato attivato. Ora è mostrato.',
  },
  saved: {
    activated: 'Service desk attivato.',
    deactivated: 'Service desk disattivato.',
    reactivated: 'Service desk riattivato.',
    assignee: 'Assegnatario predefinito cambiato.',
    guestAdded: 'Ospite aggiunto.',
    guestRemoved: 'Ospite rimosso.',
  },
}

export const desk = { en, it }
