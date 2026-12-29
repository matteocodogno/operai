import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useKeepOnSessionEnd, useSession } from '../lib/session'
import { createUploadStore, UploadsContext } from '../lib/uploads'

export function UploadsProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createUploadStore)
  const { state } = useSession()
  // Files still to arrive keep the page if the session ends (S8).
  useKeepOnSessionEnd(useSyncExternalStore(store.subscribe, store.outstanding))
  const signedOut = state.status === 'signed_out' || state.status === 'no_desk'
  useEffect(() => {
    if (signedOut) store.clear()
  }, [signedOut, store])
  return <UploadsContext.Provider value={store}>{children}</UploadsContext.Provider>
}
