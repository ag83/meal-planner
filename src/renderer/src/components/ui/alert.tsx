import { cva, type VariantProps } from 'class-variance-authority'
import React from 'react'

import { cn } from '../../lib/utils'

const alertVariants = cva('px-4 py-2.5 text-small', {
  variants: {
    variant: {
      error: 'bg-beetroot-100 text-beetroot-800',
      info: 'bg-surface-subtle text-ink'
    }
  },
  defaultVariants: { variant: 'error' }
})

export const Alert = ({
  className,
  variant,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof alertVariants>): React.JSX.Element => (
  <div className={cn(alertVariants({ variant }), className)} {...props} />
)
