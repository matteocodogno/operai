/** The new ticket form, the upload of its files and the leaving of unsaved work (design § S6, § Copy). */
const en = {
  title: 'Title',
  titleRequired: 'Enter a title.',
  /** `max`: 10 on a new ticket, 20 on one that exists. */
  descriptionHint: (max: number) =>
    `Add screenshots with the image button or by pasting them. Up to ${max} files: images up to 10 MiB, other files (PDF, Word, Excel, PowerPoint, text, CSV) up to 20 MiB.`,
  tooManyFiles: (max: number) => `Up to ${max} files per ticket.`,
  wrongType: (name: string) => `${name} is not a supported type.`,
  tooLarge: (name: string) => `${name} is too large.`,
  descriptionTooLong: 'The description is too long.',
  descriptionRefused:
    'The description could not be accepted. It may be too long, or hold pasted content that cannot be kept.',
  fileRefused: 'A file could not be accepted. Check its type and size.',
  readers: 'Everyone with access to this desk can read your ticket.',
  send: 'Send ticket',
  sending: 'Sending…',
  cancel: 'Cancel',
  closed: 'This desk no longer takes new tickets. Your text is still here so you can copy it.',
  unconfigured: 'Tickets cannot be opened right now. Try again later.',
  unconfirmed: 'We could not confirm that your ticket was sent. Press Send ticket again: it will not be sent twice.',
  alreadySent: 'This ticket had already been sent.',
  alreadySentChanged: 'This ticket had already been sent. What you changed after that is not in it.',
  openTicket: 'Open the ticket',
  notSent: 'Your ticket was not sent. Press Send ticket again.',
  tooMany: (minutes: number | null) =>
    `You have sent many tickets or files in the last hour, so nothing was sent. Try again ${wait.en(minutes)}.`,
  storageDown: 'Files cannot be saved right now, so nothing was sent. Try again later, or remove the files.',
  sent: 'Ticket sent.',
  uploading: (n: number, total: number) => `Uploading ${n} of ${total}. Keep this page open.`,
  notUploaded: (names: string) => `Your ticket was sent, but these files were not uploaded: ${names}.`,
  addWithEdit: 'Add them again with Edit.',
  cannotAdd: 'They can no longer be added.',
  fileLimit: (minutes: number | null) =>
    `You have reached the limit of files for this hour. Try again ${wait.en(minutes)}.`,
  filesCannotBeSaved: 'Files cannot be saved right now.',
  tryAgain: 'Try again',
  leaveOut: 'Leave them out',
  dismiss: 'Dismiss',
  discardTitle: 'Discard your changes?',
  discardBody: 'What you have not sent or saved is lost.',
  discard: 'Discard',
  keepEditing: 'Keep editing',
  close: 'Close',
  editor: {
    toolbar: 'Formatting',
    bold: 'Bold',
    italic: 'Italic',
    heading: 'Heading',
    bulletList: 'Bulleted list',
    orderedList: 'Numbered list',
    taskList: 'Checklist',
  },
  images: { insert: 'Insert image', uploading: 'Adding image…' },
  attachments: { add: 'Attach files', adding: 'Uploading…', pending: 'sent with the ticket' },
}

const wait = {
  en: (minutes: number | null) =>
    minutes === null ? 'in a few minutes' : minutes === 1 ? 'in 1 minute' : `in ${minutes} minutes`,
  it: (minutes: number | null) =>
    minutes === null ? 'tra qualche minuto' : minutes === 1 ? 'tra 1 minuto' : `tra ${minutes} minuti`,
}

const it: typeof en = {
  title: 'Titolo',
  titleRequired: 'Inserisci un titolo.',
  descriptionHint: (max) =>
    `Aggiungi schermate con il pulsante immagine o incollandole. Fino a ${max} file: immagini fino a 10 MiB, altri file (PDF, Word, Excel, PowerPoint, testo, CSV) fino a 20 MiB.`,
  tooManyFiles: (max) => `Fino a ${max} file per ticket.`,
  wrongType: (name) => `${name} non è di un tipo supportato.`,
  tooLarge: (name) => `${name} è troppo grande.`,
  descriptionTooLong: 'La descrizione è troppo lunga.',
  descriptionRefused:
    'La descrizione non è stata accettata. Può essere troppo lunga o contenere testo incollato che non si può conservare.',
  fileRefused: 'Un file non è stato accettato. Controlla tipo e dimensione.',
  readers: 'Chiunque abbia accesso a questo desk può leggere il tuo ticket.',
  send: 'Invia il ticket',
  sending: 'Invio…',
  cancel: 'Annulla',
  closed: 'Questo desk non accetta più nuovi ticket. Il testo è ancora qui e puoi copiarlo.',
  unconfigured: 'Al momento non è possibile aprire ticket. Riprova più tardi.',
  unconfirmed: 'Non è stato possibile confermare l’invio. Premi di nuovo Invia il ticket: non verrà inviato due volte.',
  alreadySent: 'Questo ticket era già stato inviato.',
  alreadySentChanged: 'Questo ticket era già stato inviato. Le modifiche fatte dopo non ci sono.',
  openTicket: 'Apri il ticket',
  notSent: 'Il ticket non è stato inviato. Premi di nuovo Invia il ticket.',
  tooMany: (minutes) =>
    `Hai inviato molti ticket o file nell’ultima ora, quindi non è stato inviato nulla. Riprova ${wait.it(minutes)}.`,
  storageDown:
    'Al momento non è possibile salvare i file, quindi non è stato inviato nulla. Riprova più tardi o rimuovi i file.',
  sent: 'Ticket inviato.',
  uploading: (n, total) => `Caricamento ${n} di ${total}. Tieni aperta questa pagina.`,
  notUploaded: (names) => `Il ticket è stato inviato, ma questi file non sono stati caricati: ${names}.`,
  addWithEdit: 'Aggiungili di nuovo con Modifica.',
  cannotAdd: 'Non si possono più aggiungere.',
  fileLimit: (minutes) => `Hai raggiunto il limite di file per quest’ora. Riprova ${wait.it(minutes)}.`,
  filesCannotBeSaved: 'Al momento non è possibile salvare i file.',
  tryAgain: 'Riprova',
  leaveOut: 'Continua senza',
  dismiss: 'Chiudi l’avviso',
  discardTitle: 'Scartare le modifiche?',
  discardBody: 'Quello che non hai inviato o salvato va perso.',
  discard: 'Scarta',
  keepEditing: 'Continua a modificare',
  close: 'Chiudi',
  editor: {
    toolbar: 'Formattazione',
    bold: 'Grassetto',
    italic: 'Corsivo',
    heading: 'Titolo',
    bulletList: 'Elenco puntato',
    orderedList: 'Elenco numerato',
    taskList: 'Elenco di controllo',
  },
  images: { insert: 'Inserisci immagine', uploading: 'Aggiunta immagine…' },
  attachments: { add: 'Allega file', adding: 'Caricamento…', pending: 'inviato con il ticket' },
}

export const newTicket = { en, it }
