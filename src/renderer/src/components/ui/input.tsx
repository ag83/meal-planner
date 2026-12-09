import { cva, type VariantProps } from 'class-variance-authority'
import React from 'react'

import { cn } from '../../lib/utils'

export const fieldVariants = cva(
  'w-full min-w-0 bg-surface text-ink shadow-edge-strong outline-none placeholder:text-hint focus-visible:shadow-focus aria-invalid:shadow-error-ring aria-invalid:focus-visible:shadow-focus disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-ash',
  {
    variants: {
      size: { default: 'h-11 px-3 text-body', sm: 'h-8 px-2 text-small' }
    },
    defaultVariants: { size: 'default' }
  }
)

export type InputProps = Omit<React.ComponentProps<'input'>, 'size'> &
  VariantProps<typeof fieldVariants>

export const Input = ({
  className,
  size,
  type = 'text',
  ...props
}: InputProps): React.JSX.Element => (
  <input type={type} className={cn(fieldVariants({ size }), className)} {...props} />
)
