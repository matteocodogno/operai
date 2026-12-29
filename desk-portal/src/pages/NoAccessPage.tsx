import { StatePanel } from '@operai/ui'
import { Screen } from '../components/Screen'
import { useStrings } from '../lib/localeContext'
import { useScreenFocus, useTabTitle } from '../lib/screens'
import { useClaimTitle } from '../lib/title'

/** No current entry on an active desk (AC-3.9). It shows nothing of what was on screen before. */
export function NoAccessPage() {
  const t = useStrings().desks
  useScreenFocus('no-access')
  useTabTitle(null)
  useClaimTitle(null)
  return (
    <Screen>
      <StatePanel title={t.noAccess} headingLevel={1} role="alert" focusOnMount>
        {t.noAccessBody}
      </StatePanel>
    </Screen>
  )
}
