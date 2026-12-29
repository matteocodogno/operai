/** A session that ended, by itself or because the guest signed out (design § US-3 steps 6 and 7, S8). */
const en = {
  ended: 'Your session has ended. Sign in again.',
  signedOut: 'You have signed out.',
  againTitle: 'Your session has ended',
  close: 'Close',
  notSignedIn: 'You are signed out.',
  signInAgain: 'Sign in',
}

const it: typeof en = {
  ended: 'La sessione è terminata. Accedi di nuovo.',
  signedOut: 'Sei uscito.',
  againTitle: 'La sessione è terminata',
  close: 'Chiudi',
  notSignedIn: 'La sessione non è più attiva.',
  signInAgain: 'Accedi',
}

export const session = { en, it }
