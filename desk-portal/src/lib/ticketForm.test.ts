/** Where on a form a refusal of projects-api is shown (design § S4); anything it does not name is said on its own. */
import { describe, expect, it } from 'vitest'
import { ApiError } from './api'
import { fieldOf } from './ticketForm'

describe('fieldOf', () => {
  it.each([
    [422, 'image_not_found', undefined, 'picture_gone'],
    [413, 'unknown', undefined, 'description'],
    [422, 'file_type_not_allowed', undefined, 'files'],
    [422, 'file_too_large', undefined, 'files'],
    [422, 'too_many_files', undefined, 'files'],
    [400, 'validation_failed', 'title', 'title'],
    [400, 'validation_failed', 'description', 'description'],
    [400, 'validation_failed', 'files', 'files'],
    [400, 'validation_failed', 'links', null],
    [400, 'validation_failed', undefined, null],
    [409, 'project_not_open', 'title', null],
  ])('%i %s on %s is shown at %s', (status, code, field, at) => {
    expect(fieldOf(new ApiError(status, code, { field }))).toBe(at)
  })
})
