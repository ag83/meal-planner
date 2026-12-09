import { Label as LabelPrimitive } from 'radix-ui'
import React from 'react'

import { cn } from '../../lib/utils'

export const Label = ({
  className,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>): React.JSX.Element => (
  <LabelPrimitive.Root className={cn('text-small font-semibold text-ink', className)} {...props} />
)
