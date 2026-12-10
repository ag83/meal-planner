// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'

import Layout from '../routes/layout'

afterEach(cleanup)

const renderAt = (path: string): void => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/search" element={<p>search page</p>} />
          <Route path="/add" element={<p>add page</p>} />
          <Route path="/settings" element={<p>settings page</p>} />
          <Route path="/recipe/:id" element={<p>detail page</p>} />
        </Route>
      </Routes>
    </MemoryRouter>
  )
}

const currentTabs = (): (string | null)[] =>
  screen
    .getAllByRole('link')
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map((link) => link.textContent)

describe('Layout', () => {
  it('links to the three tabs', () => {
    renderAt('/search')
    expect(screen.getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual(
      [
        ['Search', '/search'],
        ['Add', '/add'],
        ['Settings', '/settings']
      ]
    )
  })

  it.each([
    ['/search', 'Search', 'search page'],
    ['/add', 'Add', 'add page'],
    ['/settings', 'Settings', 'settings page'],
    ['/recipe/r1', 'Search', 'detail page']
  ])('shows %s under the %s tab', (path, tab, content) => {
    renderAt(path)
    expect(screen.getByText(content)).toBeTruthy()
    expect(currentTabs()).toEqual([tab])
  })

  it('draws the current tab with a tomato underline keyed to aria-current', () => {
    renderAt('/add')
    for (const link of screen.getAllByRole('link')) {
      expect(link.className).toContain('aria-[current=page]:text-action')
      expect(link.className).toContain(
        'aria-[current=page]:shadow-[inset_0_-3px_0_var(--color-action)]'
      )
    }
  })

  it('moves between tabs', async () => {
    renderAt('/recipe/r1')
    await userEvent.click(screen.getByRole('link', { name: 'Settings' }))
    expect(screen.getByText('settings page')).toBeTruthy()
    expect(currentTabs()).toEqual(['Settings'])

    await userEvent.click(screen.getByRole('link', { name: 'Search' }))
    expect(screen.getByText('search page')).toBeTruthy()
    expect(currentTabs()).toEqual(['Search'])
  })
})
