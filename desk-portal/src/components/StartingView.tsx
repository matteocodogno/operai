import { SkeletonRows, VisuallyHidden } from '@operai/ui'
import { useStrings } from '../lib/localeContext'
import { Screen } from './Screen'

export function StartingView() {
  const t = useStrings().states
  return (
    <Screen>
      <VisuallyHidden live>{t.loading}</VisuallyHidden>
      <SkeletonRows actions={0} />
    </Screen>
  )
}
