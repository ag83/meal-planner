import { describe, expect, it } from 'vitest'

import { cn } from '../utils'

describe('cn', () => {
  it('keeps a type-scale size and a role colour together', () => {
    expect(cn('text-h4', 'text-muted').split(' ').sort()).toEqual(['text-h4', 'text-muted'])
  })

  it('lets a later custom shadow win', () => {
    expect(cn('shadow-edge', 'shadow-raised')).toBe('shadow-raised')
  })

  it('lets a later type size win', () => {
    expect(cn('text-body', 'text-small')).toBe('text-small')
  })

  it('lets a later role colour win', () => {
    expect(cn('bg-surface', 'bg-action')).toBe('bg-action')
  })
})
