import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import React from 'react'

import { cn } from '../../lib/utils'

export const buttonVariants = cva(
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap font-bold outline-none transition-colors focus-visible:shadow-focus disabled:cursor-not-allowed disabled:bg-steel disabled:text-ash disabled:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-action text-white hover:bg-action-hover',
        secondary: 'bg-surface text-ink shadow-edge-strong hover:bg-surface-subtle',
        link: 'bg-transparent text-link underline underline-offset-4 hover:text-link-hover disabled:bg-transparent',
        success: 'bg-success text-white hover:bg-basil-800',
        destructive: 'bg-error text-white hover:bg-beetroot-800',
        ghost:
          'bg-transparent text-muted hover:bg-surface-subtle hover:text-ink disabled:bg-transparent'
      },
      size: {
        default: 'h-11 px-5 text-[15px]',
        lg: 'h-[52px] px-7 text-body',
        sm: 'h-8 px-3 text-small font-semibold',
        icon: 'size-11 p-0'
      }
    },
    defaultVariants: { variant: 'primary', size: 'default' }
  }
)

export type ButtonProps = React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }

export const Button = ({
  className,
  variant,
  size,
  asChild = false,
  type = 'button',
  ...props
}: ButtonProps): React.JSX.Element => {
  const Comp = asChild ? Slot.Root : 'button'
  return (
    <Comp
      {...(asChild ? {} : { type })}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}
