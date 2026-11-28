// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  useRecipesStore.setState({ items: [], loading: false })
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
