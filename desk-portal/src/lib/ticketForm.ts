/** What the new and the edit form share that is no component: where a refusal is shown, and the row of buttons. */
import { ApiError } from './api'

export type FieldProblem = 'title' | 'description_long' | 'description' | 'picture_gone' | 'files' | 'too_many_files'

/** Where a refusal that names something of the form is shown, or null. */
export function fieldOf({ status, code, field }: ApiError): FieldProblem | null {
  if (code === 'image_not_found') return 'picture_gone'
  if (status === 413) return 'description'
  if (['file_type_not_allowed', 'file_too_large', 'too_many_files'].includes(code)) return 'files'
  if (code !== 'validation_failed') return null
  return field === 'title' || field === 'description' || field === 'files' ? field : null
}

/** Full width and stacked on a narrow screen, the primary above (design § Portal frame). */
export const ACTIONS =
  'flex flex-col items-stretch gap-3 min-[30rem]:flex-row min-[30rem]:flex-wrap min-[30rem]:items-center'
