import { describe, expect, it } from 'vitest'

import { errorMessage } from '../lib/errors'

describe('errorMessage', () => {
  it.each([
    [
      new Error("Error invoking remote method 'recipes:delete': Error: file is in use"),
      'file is in use'
    ],
    [
      new Error("Error invoking remote method 'vault:pick': TypeError: x is null"),
      'TypeError: x is null'
    ],
    [new Error('database is locked'), 'database is locked'],
    ['No vault open', 'No vault open'],
    [
      new Error("see Error invoking remote method 'a': b"),
      "see Error invoking remote method 'a': b"
    ]
  ])('reads %s as "%s"', (error, message) => {
    expect(errorMessage(error)).toBe(message)
  })
})
