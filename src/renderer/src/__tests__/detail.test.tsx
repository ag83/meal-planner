// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import Detail from '../routes/detail'
import { aRecipe, aSuggestion, installApi } from './helpers'

let api: ReturnType<typeof installApi>['api']

beforeEach(() => {
  api = installApi().api
})

afterEach(cleanup)

const renderDetail = (): void => {
  render(
    <MemoryRouter initialEntries={['/add', '/recipe/r1']} initialIndex={1}>
      <Routes>
        <Route path="/recipe/:id" element={<Detail />} />
        <Route path="/search" element={<p>search page</p>} />
        <Route path="/add" element={<p>add page</p>} />
      </Routes>
    </MemoryRouter>
  )
}

const loaded = async (): Promise<void> => {
  renderDetail()
  await screen.findByRole('heading', { name: 'Борщ' })
}

const click = (name: string): Promise<void> => userEvent.click(screen.getByRole('button', { name }))

describe('Detail', () => {
  it('shows the recipe with its metadata', async () => {
    await loaded()
    expect(screen.getByText('свекла')).toBeTruthy()
    expect(screen.getByText('100 × 80px')).toBeTruthy()
    expect(screen.getByTitle('Auto-extracted').textContent).toContain('Курица')
    expect(screen.getByTitle('Added by you').textContent).toContain('Суп')
  })

  it('offers no editing or OCR controls', async () => {
    await loaded()
    expect(screen.getAllByRole('textbox')).toEqual([screen.getByPlaceholderText('Add tag…')])
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByText(/Re-run/)).toBeNull()
    expect(screen.queryByText(/OCR/)).toBeNull()
  })

  it('keeps the line breaks of the recipe text', async () => {
    api.recipes.get.mockResolvedValue(aRecipe({ text: 'первая\nвторая' }))
    await loaded()
    expect(screen.getByText(/первая/).textContent).toBe('первая\nвторая')
  })

  it('copes with an empty recipe', async () => {
    api.recipes.get.mockResolvedValue(aRecipe({ title: null, text: null, tags: [] }))
    renderDetail()
    await screen.findByRole('heading', { name: 'Untitled recipe' })
    expect(screen.queryByText('свекла')).toBeNull()
  })

  it('says so when the recipe is missing and returns to search', async () => {
    api.recipes.get.mockResolvedValue(null)
    renderDetail()
    await screen.findByText('Recipe not found.')
    await click('Back to gallery')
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

  it('can cancel deletion', async () => {
    await loaded()
    await click('Delete')
    await click('Cancel')
    expect(screen.queryByText('Delete this recipe?')).toBeNull()
    expect(api.recipes.delete).not.toHaveBeenCalled()
  })

  it('deletes after confirmation', async () => {
    await loaded()
    await click('Delete')
    await userEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1])
    expect(api.recipes.delete).toHaveBeenCalledWith('r1')
    expect(await screen.findByText('search page')).toBeTruthy()
  })

  it('goes back to search, even when opened from another tab', async () => {
    await loaded()
    await click('← Back')
    expect(screen.getByText('search page')).toBeTruthy()
  })
})
