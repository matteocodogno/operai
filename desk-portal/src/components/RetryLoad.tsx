import { Banner } from '@operai/ui'
import { useStrings } from '../lib/localeContext'
import { Screen } from './Screen'

/** Something could not be read. It never leads to sign-in, which would read as being signed out. */
export function RetryLoad({ onRetry }: { onRetry: () => void }) {
  const t = useStrings().states
  return (
    <Screen>
      <Banner tone="warning" retryLabel={t.retry} onRetry={onRetry}>
        {t.loadFailed}
      </Banner>
    </Screen>
  )
}
