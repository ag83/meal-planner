// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Alert } from '../alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle
} from '../alert-dialog'
import { Badge, tagKindTone } from '../badge'
import { Button } from '../button'
import { Card, CardContent, CardHeader, CardTitle } from '../card'
import { Input } from '../input'
import { Label } from '../label'
import { NativeSelect } from '../native-select'

afterEach(cleanup)

describe('Button', () => {
  it.each(['primary', 'secondary', 'link', 'success', 'destructive', 'ghost'] as const)(
    '%s button shows a focus ring and drops the outline',
    (variant) => {
      render(<Button variant={variant}>Go</Button>)
      const cls = screen.getByRole('button', { name: 'Go' }).className
      expect(cls).toContain('focus-visible:shadow-focus')
      expect(cls).toContain('outline-none')
    }
  )

  it('is primary and 44 px tall by default', () => {
    render(<Button>Go</Button>)
    const cls = screen.getByRole('button', { name: 'Go' }).className
    expect(cls).toContain('bg-action')
    expect(cls).toContain('h-11')
  })

  it('has a compact 32 px size for dense rows', () => {
    render(<Button size="sm">Go</Button>)
    expect(screen.getByRole('button', { name: 'Go' }).className).toContain('h-8')
  })

  it('renders the child element with asChild', () => {
    render(
      <Button asChild>
        <a href="#x">Link</a>
      </Button>
    )
    expect(screen.getByRole('link', { name: 'Link' }).className).toContain('bg-action')
  })
})

describe('form controls', () => {
  it('Input and NativeSelect show a focus ring and drop the outline', () => {
    render(
      <>
        <Input aria-label="name" />
        <NativeSelect aria-label="kind">
          <option>a</option>
        </NativeSelect>
      </>
    )
    for (const el of [screen.getByRole('textbox'), screen.getByRole('combobox')]) {
      expect(el.className).toContain('focus-visible:shadow-focus')
      expect(el.className).toContain('outline-none')
    }
  })

  it('Input marks an invalid field with the error ring', () => {
    render(<Input aria-invalid="true" aria-label="n" />)
    expect(screen.getByLabelText('n').className).toContain('aria-invalid:shadow-error-ring')
  })

  it('Input keeps the focus ring while invalid, so a keyboard user still sees where they are', () => {
    render(<Input aria-invalid="true" aria-label="n" />)
    expect(screen.getByLabelText('n').className).toContain(
      'aria-invalid:focus-visible:shadow-focus'
    )
  })

  it('Input has a compact size', () => {
    render(<Input size="sm" aria-label="n" />)
    expect(screen.getByLabelText('n').className).toContain('h-8')
  })

  it('Label points at its control', () => {
    render(
      <>
        <Label htmlFor="x">Name</Label>
        <Input id="x" />
      </>
    )
    expect(screen.getByLabelText('Name')).toBeTruthy()
  })
})

describe('Badge', () => {
  it('maps tag kinds to tones', () => {
    expect(tagKindTone).toEqual({
      ingredient: 'basil',
      dish_type: 'saffron',
      cuisine: 'aubergine',
      user: 'tomato'
    })
  })

  it('tints by tone', () => {
    render(<Badge tone="basil">Soup</Badge>)
    const cls = screen.getByText('Soup').className
    expect(cls).toContain('bg-basil-100')
    expect(cls).toContain('text-basil-800')
  })
})

describe('Card', () => {
  it('draws an edge by default and a raised shadow on request', () => {
    render(
      <>
        <Card data-testid="plain">
          <CardHeader>
            <CardTitle>Title</CardTitle>
          </CardHeader>
          <CardContent>Body</CardContent>
        </Card>
        <Card data-testid="raised" elevation="raised" />
      </>
    )
    expect(screen.getByTestId('plain').className).toContain('shadow-edge')
    expect(screen.getByTestId('raised').className).toContain('shadow-raised')
    expect(screen.getByTestId('raised').className).not.toContain('shadow-edge')
  })
})

describe('Alert', () => {
  it('keeps the role the caller gives it and tints errors', () => {
    render(<Alert role="alert">Failed</Alert>)
    expect(screen.getByRole('alert').className).toContain('bg-beetroot-100')
  })
})

describe('AlertDialog', () => {
  const dialog = (onOpenChange: (open: boolean) => void, onAction = vi.fn()): React.JSX.Element => (
    <AlertDialog open onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogTitle>Delete this recipe?</AlertDialogTitle>
        <AlertDialogDescription>It will be gone.</AlertDialogDescription>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={onAction}>
          Delete
        </AlertDialogAction>
      </AlertDialogContent>
    </AlertDialog>
  )

  it('opens as an alertdialog named by its title', async () => {
    render(dialog(vi.fn()))
    expect(await screen.findByRole('alertdialog', { name: 'Delete this recipe?' })).toBeTruthy()
  })

  it('asks to close on Cancel without running the action', async () => {
    const onOpenChange = vi.fn()
    const onAction = vi.fn()
    render(dialog(onOpenChange, onAction))
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onAction).not.toHaveBeenCalled()
  })

  it('asks to close on Escape', async () => {
    const onOpenChange = vi.fn()
    render(dialog(onOpenChange))
    await screen.findByRole('alertdialog')
    await userEvent.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
