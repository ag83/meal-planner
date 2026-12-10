import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

const RAMPS = ['tomato', 'basil', 'saffron', 'aubergine', 'beetroot'] as const
const STEPS = [100, 400, 600, 800] as const

const colors = [
  ...RAMPS.flatMap((ramp) => STEPS.map((step) => `${ramp}-${step}`)),
  'salt',
  'white',
  'rice',
  'steel',
  'ash',
  'cast-iron',
  'pepper',
  'bg',
  'surface',
  'surface-subtle',
  'ink',
  'muted',
  'hint',
  'action',
  'action-hover',
  'link',
  'link-hover',
  'success',
  'warning',
  'error',
  'selected'
]

// Without these, tailwind-merge cannot tell `text-h4` (a size) from `text-muted` (a colour)
// and drops one of two classes that belong together.
const merge = extendTailwindMerge({
  extend: {
    theme: {
      color: colors,
      text: ['display', 'h1', 'h2', 'h3', 'h4', 'body-lg', 'body', 'small', 'overline'],
      shadow: [
        'edge',
        'edge-strong',
        'divider',
        'raised',
        'floating',
        'overlay',
        'focus',
        'selected',
        'error-ring'
      ]
    }
  }
})

export const cn = (...inputs: ClassValue[]): string => merge(clsx(inputs))
