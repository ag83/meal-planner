import React from 'react'

import { cn } from '../../lib/utils'

export const Card = ({
  className,
  elevation = 'edge',
  ...props
}: React.ComponentProps<'div'> & { elevation?: 'edge' | 'raised' }): React.JSX.Element => (
  <div
    className={cn(
      'bg-surface',
      elevation === 'raised' ? 'shadow-raised' : 'shadow-edge',
      className
    )}
    {...props}
  />
)

export const CardHeader = ({
  className,
  ...props
}: React.ComponentProps<'div'>): React.JSX.Element => (
  <div
    className={cn('flex items-baseline justify-between px-4 py-3.5 shadow-divider', className)}
    {...props}
  />
)

export const CardTitle = ({
  className,
  ...props
}: React.ComponentProps<'h3'>): React.JSX.Element => (
  <h3 className={cn('text-body font-bold', className)} {...props} />
)

export const CardContent = ({
  className,
  ...props
}: React.ComponentProps<'div'>): React.JSX.Element => (
  <div className={cn('p-4', className)} {...props} />
)
