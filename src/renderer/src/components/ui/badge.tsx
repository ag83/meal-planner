import { cva, type VariantProps } from 'class-variance-authority'
import React from 'react'

import type { TagKind } from '../../../../shared/types'
import { cn } from '../../lib/utils'

const badgeVariants = cva(
  'inline-flex h-7 max-w-full items-center gap-1 truncate px-2.5 text-[13px] font-semibold',
  {
    variants: {
      tone: {
        basil: 'bg-basil-100 text-basil-800',
        saffron: 'bg-saffron-100 text-saffron-800',
        aubergine: 'bg-aubergine-100 text-aubergine-600',
        tomato: 'bg-tomato-100 text-tomato-800',
        beetroot: 'bg-beetroot-100 text-beetroot-800',
        neutral: 'bg-surface-subtle text-ink'
      }
    },
    defaultVariants: { tone: 'neutral' }
  }
)

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>

export const tagKindTone: Record<TagKind, BadgeTone> = {
  ingredient: 'basil',
  dish_type: 'saffron',
  cuisine: 'aubergine',
  user: 'tomato'
}

export const Badge = ({
  className,
  tone,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants>): React.JSX.Element => (
  <span className={cn(badgeVariants({ tone }), className)} {...props} />
)
