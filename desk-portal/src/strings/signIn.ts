/** Signing in: the email step, the code step and signing in again over a form (design § S1, S2, S8). */
const en = {
  title: 'Sign in',
  intro: 'Enter your email address. We send you a code to sign in; there is no password.',
  email: 'Email address',
  emailInvalid: 'Enter a valid email address.',
  sendCode: 'Send code',
  sending: 'Sending…',
  haveCode: 'I already have a code',
  sentTo: (email: string) =>
    `If ${email} has access to a service desk, we have sent it a code. It is valid for 10 minutes.`,
  code: 'Code',
  codeHint: '8 digits. Only the newest code works; after 5 wrong tries it stops working.',
  codeIncomplete: 'Enter the 8 digits of the code.',
  submit: 'Sign in',
  signingIn: 'Signing in…',
  refused: 'That code did not work. It may be wrong, already used or expired. Ask for a new code.',
  /** `minutes` is null when the server did not say how long. */
  tooMany: (minutes: number | null) =>
    minutes === null
      ? 'Too many tries. Try again in a few minutes.'
      : `Too many tries. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
  sendNew: 'Send a new code',
  sentAgain:
    'If this address has access, a new code is on its way. Use the newest one you received. If nothing arrives, wait 10 minutes before asking again.',
  otherAddress: 'Use another address',
  unavailable: 'Sign-in is not available right now.',
  noCookie: 'Your browser did not keep you signed in. Allow cookies for this site and try again.',
  requestFailed: 'That did not work. Check your connection and try again.',
}

const it: typeof en = {
  title: 'Accedi',
  intro: 'Inserisci il tuo indirizzo email. Ti mandiamo un codice per accedere; non c’è una password.',
  email: 'Indirizzo email',
  emailInvalid: 'Inserisci un indirizzo email valido.',
  sendCode: 'Invia il codice',
  sending: 'Invio…',
  haveCode: 'Ho già un codice',
  sentTo: (email) =>
    `Se ${email} ha accesso a un service desk, abbiamo mandato un codice a quell’indirizzo. È valido per 10 minuti.`,
  code: 'Codice',
  codeHint: '8 cifre. Vale solo il codice più recente; dopo 5 tentativi errati smette di funzionare.',
  codeIncomplete: 'Inserisci le 8 cifre del codice.',
  submit: 'Accedi',
  signingIn: 'Accesso…',
  refused: 'Il codice non ha funzionato. Può essere errato, già usato o scaduto. Chiedine uno nuovo.',
  tooMany: (minutes) =>
    minutes === null
      ? 'Troppi tentativi. Riprova tra qualche minuto.'
      : `Troppi tentativi. Riprova tra ${minutes} ${minutes === 1 ? 'minuto' : 'minuti'}.`,
  sendNew: 'Invia un nuovo codice',
  sentAgain:
    'Se questo indirizzo ha accesso, un nuovo codice è in arrivo. Usa il più recente ricevuto. Se non arriva nulla, aspetta 10 minuti prima di richiederlo.',
  otherAddress: 'Usa un altro indirizzo',
  unavailable: 'L’accesso non è disponibile in questo momento.',
  noCookie: 'Il browser non ha mantenuto l’accesso. Consenti i cookie per questo sito e riprova.',
  requestFailed: 'Non ha funzionato. Controlla la connessione e riprova.',
}

export const signIn = { en, it }
