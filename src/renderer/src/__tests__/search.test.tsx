// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RecipeSummary } from '../../../shared/types'
import Search from '../routes/search'
import { useRecipesStore } from '../stores/useRecipesStore'
import { useTagFilterStore } from '../stores/useTagFilterStore'
import { aSuggestion, aSummary, installApi, stubLayout } from './helpers'

let api: ReturnType<typeof installApi>['api']

const items = [
  aSummary({ id: 'b', title: 'Борщ', createdAt: 1, tagCount: 1 }),
  aSummary({ id: 'a', title: 'Азу', createdAt: 3, tagCount: 2 }),
  aSummary({ id: 'c', title: null, createdAt: 2 })
]

beforeEach(() => {
  api = installApi().api
  useRecipesStore.setState({ items: [], loading: false, loaded: false })
  useTagFilterStore.setState({ selectedTags: [], mode: 'and' })
  stubLayout()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const renderSearch = (): HTMLElement => {
  const { container } = render(
    <MemoryRouter initialEntries={['/search']}>
      <Routes>
        <Route path="/search" element={<Search />} />
        <Route path="/add" element={<p>add page</p>} />
        <Route path="/recipe/:id" element={<p>detail page</p>} />
      </Routes>
    </MemoryRouter>
  )
  return container
}

const order = (): string[] =>
  screen.getAllByRole('link').map((a) => a.getAttribute('href') as string)

const click = (name: string): Promise<void> => userEvent.click(screen.getByRole('button', { name }))

describe('Search', () => {
  it('shows a short empty state that links to the Add tab', async () => {
    renderSearch()
    expect(await screen.findByText('No recipes yet.')).toBeTruthy()
    expect(screen.queryByText(/Drop photos|JPG/)).toBeNull()

    await userEvent.click(screen.getByRole('link', { name: 'Add recipes' }))
    expect(screen.getByText('add page')).toBeTruthy()
  })

  it('has no title, add, vault or settings controls', async () => {
    api.recipes.list.mockResolvedValue(items)
    renderSearch()
    await screen.findByText('3 recipes')

    expect(screen.queryByText('My Recipes')).toBeNull()
    for (const name of ['+ Add Recipes', 'Switch vault', 'Settings']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  })

  it('ignores dragged and dropped files', async () => {
    const container = renderSearch()
    const surface = (await screen.findByText('No recipes yet.')).parentElement!

    fireEvent.dragEnter(surface)
    expect(screen.queryByText('Drop recipe photos')).toBeNull()
    fireEvent.drop(container.firstElementChild!, {
      dataTransfer: { files: [{ path: '/in/a.jpg' }] }
    })
    expect(api.recipes.ingest).not.toHaveBeenCalled()
  })

  it('does not load recipes without a vault', async () => {
    api.vault.getCurrent.mockResolvedValue(null)
    renderSearch()
    await screen.findByText('No recipes yet.')
    expect(api.recipes.list).not.toHaveBeenCalled()
  })

  it('waits for the first load before saying there are no recipes', async () => {
    let finish!: (items: RecipeSummary[]) => void
    api.recipes.list.mockReturnValue(new Promise((done) => (finish = done)))
    renderSearch()

    expect(screen.queryByText('No recipes yet.')).toBeNull()
    await screen.findByText('Loading…')
    expect(screen.queryByText('No recipes yet.')).toBeNull()

    await act(async () => finish([]))
    await screen.findByText('No recipes yet.')
  })

  it('keeps the grid on screen while the recipes refresh in the background', async () => {
    api.recipes.list.mockResolvedValueOnce(items)
    renderSearch()
    const card = await screen.findByRole('img', { name: 'Борщ' })
    let finish!: (items: RecipeSummary[]) => void
    api.recipes.list.mockReturnValueOnce(new Promise((done) => (finish = done)))

    act(() => void useRecipesStore.getState().load())

    expect(screen.queryByText('Loading…')).toBeNull()
    expect(card.isConnected).toBe(true)
    // Older than the rest, so the existing cards keep their rows of the virtual grid.
    await act(async () => finish([...items, aSummary({ id: 'd', title: 'Долма', createdAt: 0 })]))
    await screen.findByText('4 recipes')
    expect(card.isConnected).toBe(true)
  })

  it('loads the recipes of a vault switched to while it was closed', async () => {
    api.recipes.list.mockResolvedValueOnce(items)
    const first = render(
      <MemoryRouter>
        <Search />
      </MemoryRouter>
    )
    await screen.findByText('3 recipes')
    first.unmount()

    api.recipes.list.mockResolvedValueOnce([aSummary({ id: 'n', title: 'Новый', createdAt: 9 })])
    renderSearch()

    await screen.findByText('1 recipe')
    expect(screen.getByRole('img', { name: 'Новый' })).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Борщ' })).toBeNull()
  })

  it('refetches the tag-filtered results when the recipes change, without blanking them', async () => {
    api.recipes.list.mockResolvedValue(items)
    api.recipes.filterByTags.mockResolvedValue([items[0]])
    useTagFilterStore.setState({ selectedTags: [aSuggestion()] })
    renderSearch()
    const card = await screen.findByRole('img', { name: 'Борщ' })
    await waitFor(() => expect(useRecipesStore.getState().loaded).toBe(true))
    const calls = api.recipes.filterByTags.mock.calls.length
    let finish!: (found: RecipeSummary[]) => void
    api.recipes.filterByTags.mockReturnValueOnce(new Promise((done) => (finish = done)))
    const added = aSummary({ id: 'd', title: 'Долма', createdAt: 4 })

    act(() => useRecipesStore.setState({ items: [...items, added] }))

    expect(api.recipes.filterByTags).toHaveBeenCalledTimes(calls + 1)
    expect(screen.queryByText('Loading…')).toBeNull()
    expect(card.isConnected).toBe(true)
    await act(async () => finish([items[0], added]))
    await screen.findByText('2 recipes')
  })

  it('lists, counts and sorts recipes', async () => {
    api.recipes.list.mockResolvedValue(items)
    renderSearch()
    await screen.findByText('3 recipes')
    expect(order()).toEqual(['/recipe/a', '/recipe/c', '/recipe/b'])
    expect(screen.getByText('1 tag')).toBeTruthy()
    expect(screen.getByText('2 tags')).toBeTruthy()

    await userEvent.selectOptions(screen.getByRole('combobox'), 'oldest')
    expect(order()).toEqual(['/recipe/b', '/recipe/c', '/recipe/a'])
    await userEvent.selectOptions(screen.getByRole('combobox'), 'title')
    expect(order()).toEqual(['/recipe/c', '/recipe/a', '/recipe/b'])
  })

  it('shows the thumbnail of a recipe with an image', async () => {
    api.recipes.list.mockResolvedValue([items[0]])
    renderSearch()
    const image = await screen.findByRole('img', { name: 'Борщ' })
    expect(image.getAttribute('src')).toBe('recipe-thumb://thumb/b')
  })

  it.each([
    ['Щи', 'Щи'],
    [null, 'Untitled recipe']
  ])('shows a title-only card for a recipe without an image (%s)', async (title, shown) => {
    api.recipes.list.mockResolvedValue([
      aSummary({ id: 'w', type: 'web', ext: null, title, width: 0, height: 0 })
    ])
    renderSearch()

    const card = (await screen.findByText(shown)).closest('a')!
    expect(card.getAttribute('href')).toBe('/recipe/w')
    expect(card.textContent).toBe(shown)
    expect(document.querySelector('img')).toBeNull()
  })

  it('opens a recipe', async () => {
    api.recipes.list.mockResolvedValue([items[0]])
    renderSearch()
    await screen.findByText('1 recipe')
    await userEvent.click(screen.getByRole('link'))
    expect(screen.getByText('detail page')).toBeTruthy()
  })

  it('filters by selected tags with AND and OR', async () => {
    api.recipes.list.mockResolvedValue(items)
    api.recipes.filterByTags.mockResolvedValue([items[0]])
    api.tags.suggest.mockResolvedValue([aSuggestion()])
    renderSearch()
    await screen.findByText('3 recipes')

    await userEvent.type(screen.getByPlaceholderText('Поиск тегов…'), 'печ')
    fireEvent.mouseDown(await screen.findByText('Печень'))
    await screen.findByText('1 recipe')
    expect(api.recipes.filterByTags).toHaveBeenLastCalledWith([10], 'and')

    act(() => useTagFilterStore.getState().addTag(aSuggestion({ id: 11, label: 'Курица' })))
    await click('OR')
    await waitFor(() => expect(api.recipes.filterByTags).toHaveBeenLastCalledWith([10, 11], 'or'))
    await click('AND')
    await waitFor(() => expect(api.recipes.filterByTags).toHaveBeenLastCalledWith([10, 11], 'and'))

    await click('Remove Курица')
    await click('Clear all')
    await screen.findByText('3 recipes')
  })

  it('marks the active match mode with aria-pressed', async () => {
    api.recipes.list.mockResolvedValue(items)
    api.recipes.filterByTags.mockResolvedValue([items[0]])
    useTagFilterStore.setState({
      selectedTags: [aSuggestion(), aSuggestion({ id: 11, label: 'Курица' })]
    })
    renderSearch()
    const pressed = (name: string): string | null =>
      screen.getByRole('button', { name }).getAttribute('aria-pressed')
    expect([pressed('AND'), pressed('OR')]).toEqual(['true', 'false'])

    await click('OR')
    expect([pressed('AND'), pressed('OR')]).toEqual(['false', 'true'])
  })

  it('stops loading when the filter is cleared while a search is still running', async () => {
    api.recipes.list.mockResolvedValue(items)
    api.recipes.filterByTags.mockReturnValue(new Promise(() => {}))
    useTagFilterStore.setState({ selectedTags: [aSuggestion()] })
    renderSearch()
    await screen.findByText('Loading…')

    await click('Clear all')

    expect(await screen.findByRole('img', { name: 'Борщ' })).toBeTruthy()
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('shows a no-match state when filtering fails and clears it', async () => {
    api.recipes.list.mockResolvedValue(items)
    api.recipes.filterByTags.mockRejectedValue(new Error('x'))
    useTagFilterStore.setState({ selectedTags: [aSuggestion()] })
    renderSearch()
    await screen.findByText('No recipes match the selected tags')
    await click('Clear filter')
    await screen.findByText('3 recipes')
  })
})
