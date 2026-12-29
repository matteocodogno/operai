/** Which desks the guest has (design § S3 and US-3 step 8). */
const en = {
  noAccess: 'You no longer have access to any desk',
  noAccessBody: 'If you expected access, ask the person you work with at wellD.',
  unavailable: 'This desk is not available',
  /** The browser tab of a desk's screen; it never holds a desk's name. */
  tabTitle: 'Tickets',
}

const it: typeof en = {
  noAccess: 'Non hai più accesso ad alcun desk',
  noAccessBody: 'Se ti aspettavi di averlo, chiedi alla persona di wellD con cui lavori.',
  unavailable: 'Questo desk non è disponibile',
  tabTitle: 'Ticket',
}

export const desks = { en, it }
