import { type VariantProps } from 'class-variance-authority'
import React from 'react'

import { cn } from '../../lib/utils'
import { fieldVariants } from './input'

export type NativeSelectProps = Omit<React.ComponentProps<'select'>, 'size'> &
  VariantProps<typeof fieldVariants>

export const NativeSelect = ({
  className,
  size,
  ...props
}: NativeSelectProps): React.JSX.Element => (
  <select className={cn(fieldVariants({ size }), 'cursor-pointer', className)} {...props} />
)
