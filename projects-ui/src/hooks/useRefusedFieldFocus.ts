import { useEffect, useRef, useState } from 'react'
import { focusFirstInvalid } from '@operai/ui'

/**
 * useRefusedFieldFocus — a refused field takes the focus (design-system.md § Forms; specs/20261221-service-desk design S4,
 * S5, S10), whether the form's own check or the server refused it. The form disables its fields while the request runs, so the focus waits
 * for the render that enables them again and draws the message: call `focusRefused` with the state that sets the error, and
 * put `fieldsRef` on the element around the fields.
 */
export function useRefusedFieldFocus() {
  const fieldsRef = useRef<HTMLDivElement>(null)
  // A fresh object each time: the same field refused twice takes the focus twice.
  const [refusal, setRefusal] = useState<object | null>(null)
  useEffect(() => {
    if (refusal !== null) focusFirstInvalid(fieldsRef.current)
  }, [refusal])
  return { fieldsRef, focusRefused: () => setRefusal({}) }
}
