// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { RecipeFull } from '../../../shared/types'
import Detail from '../routes/detail'
import { aRecipe, aSuggestion, installApi } from './helpers'

let api: ReturnType<typeof installApi>['api']

beforeEach(() => {
  api = installApi().api
})

afterEach(cleanup)

const aWebRecipe = (patch: Partial<RecipeFull> = {}): RecipeFull =>
  aRecipe({
    type: 'web',
    sourceUrl: 'https://example.com/borsch',
    text: 'Ингредиенты\n• Свёкла — 2 шт.',
    ingredients: ['Свёкла — 2 шт.', 'Капуста — 300 г'],
    steps: ['Нарежьте свёклу.', 'Варите 40 минут.'],
    ...patch
  })

const renderDetail = (): void => {
  render(
    <MemoryRouter initialEntries={['/add', '/recipe/r1']} initialIndex={1}>
      <Link to="/recipe/r2">next recipe</Link>
      <Routes>
        <Route path="/recipe/:id" element={<Detail />} />
        <Route path="/search" element={<p>search page</p>} />
        <Route path="/add" element={<p>add page</p>} />
      </Routes>
    </MemoryRouter>
  )
}

const loaded = async (recipe: RecipeFull = aRecipe()): Promise<void> => {
  api.recipes.get.mockResolvedValue(recipe)
  renderDetail()
  await screen.findByRole('heading', { level: 1 })
}

const click = (name: string): Promise<void> => userEvent.click(screen.getByRole('button', { name }))

const confirmDelete = async (): Promise<void> => {
  await click('Delete')
  const dialog = await screen.findByRole('alertdialog')
  await userEvent.click(within(dialog).getByRole('button', { name: /^Delete/ }))
}

const main = (): HTMLElement => screen.getByTestId('recipe-main')

const images = (): HTMLImageElement[] => Array.from(document.querySelectorAll('img'))

const itemsOf = (list: HTMLElement): (string | null)[] =>
  within(list)
    .getAllByRole('listitem')
    .map((item) => item.textContent)

describe('Detail of a photo recipe', () => {
  it('shows the picture as the main part, with the title and text beside it', async () => {
    await loaded()
    const picture = within(main()).getByRole('img', { name: 'Борщ' })
    expect(picture.getAttribute('src')).toBe('recipe-thumb://full/r1')
    expect(screen.getByRole('heading', { level: 1, name: 'Борщ' })).toBeTruthy()
    expect(screen.getByText('свекла')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open original' })).toBeNull()
  })

  it('keeps the line breaks of the recipe text', async () => {
    await loaded(aRecipe({ text: 'первая\nвторая' }))
    const text = screen.getByText(/первая/)
    expect(text.textContent).toBe('первая\nвторая')
    expect(text.classList).toContain('whitespace-pre-wrap')
  })

  it('copes with an empty recipe', async () => {
    await loaded(aRecipe({ title: null, text: null, tags: [] }))
    expect(screen.getByRole('heading', { name: 'Untitled recipe' })).toBeTruthy()
    expect(screen.queryByText('свекла')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull()
  })
})

describe('Detail of a web recipe', () => {
  it('shows ingredients and numbered steps as the main part', async () => {
    await loaded(aWebRecipe())
    const column = within(main())
    expect(column.getByRole('heading', { level: 1, name: 'Борщ' })).toBeTruthy()
    expect(column.getByRole('heading', { name: 'Ингредиенты' })).toBeTruthy()
    expect(column.getByRole('heading', { name: 'Приготовление' })).toBeTruthy()
    expect(column.getByPlaceholderText('Add tag…')).toBeTruthy()
    expect(column.getByRole('button', { name: 'Remove Курица' })).toBeTruthy()

    const [ingredients, steps] = column.getAllByRole('list')
    expect(ingredients.tagName).toBe('UL')
    expect(itemsOf(ingredients)).toEqual(['Свёкла — 2 шт.', 'Капуста — 300 г'])
    expect(steps.tagName).toBe('OL')
    expect(itemsOf(steps)).toEqual(['Нарежьте свёклу.', 'Варите 40 минут.'])
    // The text repeats the structured body, so it is not shown on top of it.
    expect(column.queryByText(/•/)).toBeNull()
  })

  it('shows only the ingredients when there are no steps', async () => {
    await loaded(aWebRecipe({ steps: null }))
    expect(screen.getByRole('heading', { name: 'Ингредиенты' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Приготовление' })).toBeNull()
    expect(screen.getAllByRole('list')).toHaveLength(1)
    expect(screen.queryByText(/•/)).toBeNull()
  })

  it('shows only the steps when there are no ingredients', async () => {
    await loaded(aWebRecipe({ ingredients: null }))
    expect(screen.getByRole('heading', { name: 'Приготовление' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Ингредиенты' })).toBeNull()
    expect(screen.getByRole('list').tagName).toBe('OL')
    expect(screen.queryByText(/•/)).toBeNull()
  })

  it('falls back to the text, line breaks preserved, without a structured body', async () => {
    await loaded(aWebRecipe({ ingredients: null, steps: null, text: 'первая\n\nвторая' }))
    const text = within(main()).getByText(/первая/)
    expect(text.textContent).toBe('первая\n\nвторая')
    expect(text.classList).toContain('whitespace-pre-wrap')
    expect(screen.queryByRole('list')).toBeNull()
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull()
  })

  it('puts the dish picture beside the main part', async () => {
    await loaded(aWebRecipe())
    const picture = screen.getByRole('img', { name: 'Борщ' })
    expect(picture.getAttribute('src')).toBe('recipe-thumb://thumb/r1')
    expect(main().contains(picture)).toBe(false)
  })

  it('shows no picture when there is none', async () => {
    await loaded(aWebRecipe({ ext: null }))
    expect(images()).toEqual([])
    expect(screen.getByRole('button', { name: 'Open original' })).toBeTruthy()
  })

  it('opens the original page', async () => {
    await loaded(aWebRecipe())
    await click('Open original')
    expect(api.recipes.openSource).toHaveBeenCalledWith('r1')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says why the original page could not be opened', async () => {
    api.recipes.openSource.mockRejectedValue(new Error('Recipe has no source link'))
    await loaded(aWebRecipe())
    await click('Open original')
    expect((await screen.findByRole('alert')).textContent).toBe('Recipe has no source link')
    expect(screen.getByRole('heading', { name: 'Борщ' })).toBeTruthy()
  })
})

describe('Detail', () => {
  it('marks where each tag came from', async () => {
    await loaded()
    expect(screen.getByTitle('Auto-extracted').textContent).toContain('Курица')
    expect(screen.getByTitle('Added by you').textContent).toContain('Суп')
  })

  it.each([
    ['photo', aRecipe()],
    ['web', aWebRecipe()]
  ])('offers no editing or OCR controls for a %s recipe', async (_type, recipe) => {
    await loaded(recipe)
    expect(screen.getAllByRole('textbox')).toEqual([screen.getByPlaceholderText('Add tag…')])
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByText(/Re-run/)).toBeNull()
    expect(screen.queryByText(/OCR/)).toBeNull()
    expect(screen.queryByText(/100 × 80/)).toBeNull()
  })

  it('says so when the recipe is missing and returns to search', async () => {
    api.recipes.get.mockResolvedValue(null)
    renderDetail()
    await screen.findByText('Recipe not found.')
    await click('Back to search')
    expect(screen.getByText('search page')).toBeTruthy()
  })

  it('says why the recipe could not be loaded and returns to search', async () => {
    api.recipes.get.mockRejectedValue(new Error('database is locked'))
    renderDetail()
    expect((await screen.findByRole('alert')).textContent).toBe('database is locked')
    expect(screen.queryByText('Loading…')).toBeNull()
    await click('Back to search')
    expect(screen.getByText('search page')).toBeTruthy()
  })

  it('removes and adds tags', async () => {
    await loaded()
    await click('Remove Курица')
    expect(api.recipes.setTag).toHaveBeenCalledWith('r1', 1, false)
    await waitFor(() => expect(screen.queryByText('Курица')).toBeNull())

    api.tags.suggest.mockResolvedValue([aSuggestion()])
    api.recipes.get.mockResolvedValue(
      aRecipe({
        tags: [{ tagId: 10, label: 'Печень', kind: 'ingredient', source: 'user', confidence: 1 }]
      })
    )
    await userEvent.type(screen.getByPlaceholderText('Add tag…'), 'печ')
    fireEvent.mouseDown(await screen.findByText('Печень'))

    expect(api.recipes.setTag).toHaveBeenLastCalledWith('r1', 10, true)
    expect(await screen.findByRole('button', { name: 'Remove Печень' })).toBeTruthy()
  })

  it('keeps a tag that could not be removed, until a retry succeeds', async () => {
    api.recipes.setTag.mockRejectedValueOnce(new Error('database is locked'))
    await loaded()
    await click('Remove Курица')
    expect((await screen.findByRole('alert')).textContent).toBe('database is locked')
    expect(screen.getByRole('button', { name: 'Remove Курица' })).toBeTruthy()

    await click('Remove Курица')
    await waitFor(() => expect(screen.queryByText('Курица')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says why a tag could not be added', async () => {
    api.recipes.setTag.mockRejectedValue(new Error('database is locked'))
    api.tags.suggest.mockResolvedValue([aSuggestion()])
    await loaded()
    await userEvent.type(screen.getByPlaceholderText('Add tag…'), 'печ')
    fireEvent.mouseDown(await screen.findByText('Печень'))

    expect((await screen.findByRole('alert')).textContent).toBe('database is locked')
    expect(screen.queryByRole('button', { name: 'Remove Печень' })).toBeNull()
  })

  it.each([
    [aRecipe(), 'The recipe, its image and its tags will be permanently removed.'],
    [
      aRecipe({ type: 'web', ext: null, sourceUrl: 'https://x.test/r' }),
      'The recipe and its tags will be permanently removed.'
    ]
  ])('says what deleting removes', async (recipe, copy) => {
    await loaded(recipe)
    await click('Delete')
    expect(screen.getByText(copy)).toBeTruthy()
  })

  it('can cancel deletion', async () => {
    await loaded()
    await click('Delete')
    await click('Cancel')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(api.recipes.delete).not.toHaveBeenCalled()
  })

  it('closes the dialog on Escape without deleting', async () => {
    await loaded()
    await click('Delete')
    await screen.findByRole('alertdialog')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(api.recipes.delete).not.toHaveBeenCalled()
  })

  it('deletes once when the confirm button is pressed twice', async () => {
    let finish!: () => void
    api.recipes.delete.mockReturnValue(
      new Promise<undefined>((resolve) => (finish = () => resolve(undefined)))
    )
    await loaded()
    await click('Delete')
    const dialog = await screen.findByRole('alertdialog')
    const confirm = within(dialog).getByRole('button', { name: 'Delete' })
    await userEvent.click(confirm)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deleting…' }))
    expect(api.recipes.delete).toHaveBeenCalledTimes(1)
    await act(async () => finish())
  })

  it('deletes after confirmation', async () => {
    await loaded()
    await confirmDelete()
    expect(api.recipes.delete).toHaveBeenCalledWith('r1')
    expect(await screen.findByText('search page')).toBeTruthy()
  })

  it('stays on the recipe when deletion fails, and can try again', async () => {
    api.recipes.delete.mockRejectedValueOnce(
      new Error("Error invoking remote method 'recipes:delete': Error: file is in use")
    )
    await loaded()
    await confirmDelete()
    expect((await screen.findByRole('alert')).textContent).toBe('file is in use')
    expect(screen.queryByText('Delete this recipe?')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Борщ' })).toBeTruthy()

    await confirmDelete()
    expect(await screen.findByText('search page')).toBeTruthy()
  })

  it('goes back to search, even when opened from another tab', async () => {
    await loaded()
    await click('← Back')
    expect(screen.getByText('search page')).toBeTruthy()
  })
})

describe('Detail when the recipe id changes', () => {
  const nextRecipe = (): Promise<void> =>
    userEvent.click(screen.getByRole('link', { name: 'next recipe' }))

  const deferred = (): {
    promise: Promise<RecipeFull | null>
    resolve: (recipe: RecipeFull | null) => void
  } => {
    let resolve!: (recipe: RecipeFull | null) => void
    const promise = new Promise<RecipeFull | null>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }

  it('drops the previous recipe, its dialog and its error while the next one loads', async () => {
    api.recipes.openSource.mockRejectedValue(new Error('no link'))
    await loaded(aWebRecipe())
    await click('Open original')
    await screen.findByRole('alert')
    await click('Delete')

    const next = deferred()
    api.recipes.get.mockReturnValue(next.promise)
    // The open dialog makes the page inert, so only code can navigate away from it.
    fireEvent.click(screen.getByRole('link', { name: 'next recipe', hidden: true }))

    expect(api.recipes.get).toHaveBeenLastCalledWith('r2')
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(screen.queryByText('Борщ')).toBeNull()

    await act(async () => next.resolve(aRecipe({ id: 'r2', title: 'Плов' })))
    expect(screen.getByRole('heading', { name: 'Плов' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Delete this recipe?')).toBeNull()
  })

  it('ignores a late answer for the previous recipe', async () => {
    const first = deferred()
    api.recipes.get.mockReturnValueOnce(first.promise)
    api.recipes.get.mockResolvedValue(aRecipe({ id: 'r2', title: 'Плов' }))
    renderDetail()
    await nextRecipe()
    await screen.findByRole('heading', { name: 'Плов' })

    await act(async () => first.resolve(aRecipe()))
    expect(screen.getByRole('heading', { name: 'Плов' })).toBeTruthy()
    expect(screen.queryByText('Борщ')).toBeNull()
  })

  it('does not keep the previous recipe when the next one is missing', async () => {
    await loaded()
    api.recipes.get.mockResolvedValue(null)
    await nextRecipe()
    expect(await screen.findByText('Recipe not found.')).toBeTruthy()
    expect(screen.queryByText('Борщ')).toBeNull()
  })
})
