// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from '../App'
import FirstRun from '../routes/first-run'
import Root from '../routes/root'
import { aVault, installApi, stubLayout } from './helpers'

let api: ReturnType<typeof installApi>['api']

beforeEach(() => {
  api = installApi().api
  window.location.hash = ''
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const renderAt = (element: React.JSX.Element): void => {
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={element} />
        <Route path="/search" element={<p>search page</p>} />
        <Route path="/first-run" element={<p>first run page</p>} />
      </Routes>
    </MemoryRouter>
  )
}

describe('Root', () => {
  it('goes to search when a vault is open', async () => {
    renderAt(<Root />)
    expect(await screen.findByText('search page')).toBeTruthy()
  })

  it('goes to first run without a vault', async () => {
    api.vault.getCurrent.mockResolvedValue(null)
    renderAt(<Root />)
    expect(await screen.findByText('first run page')).toBeTruthy()
  })
})

describe('FirstRun', () => {
  const choose = (): Promise<void> =>
    userEvent.click(screen.getByRole('button', { name: 'Choose folder' }))

  it('opens search after picking a folder', async () => {
    api.vault.pick.mockResolvedValue(aVault())
    renderAt(<FirstRun />)
    await choose()
    expect(await screen.findByText('search page')).toBeTruthy()
  })

  it('stays put when the picker is cancelled', async () => {
    renderAt(<FirstRun />)
    await choose()
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeTruthy()
  })

  it.each([
    [new Error('disk full'), 'disk full'],
    ['weird', 'Failed to open vault folder.']
  ])('shows a failure', async (failure, message) => {
    api.vault.pick.mockRejectedValue(failure)
    renderAt(<FirstRun />)
    await choose()
    expect(await screen.findByText(message)).toBeTruthy()
  })
})

describe('App', () => {
  // The router is built when App is first imported, so each cold start needs a fresh import.
  const coldStart = async (): Promise<void> => {
    vi.resetModules()
    const { default: FreshApp } = await import('../App')
    render(<FreshApp />)
  }

  it('lands on search on a cold start with a vault', async () => {
    stubLayout()
    await coldStart()
    expect(await screen.findByText('No recipes yet.')).toBeTruthy()
    expect(window.location.hash).toBe('#/search')
    expect(screen.getByRole('link', { name: 'Search' }).getAttribute('aria-current')).toBe('page')
  })

  it('reaches the other tabs', async () => {
    stubLayout()
    await coldStart()
    await userEvent.click(await screen.findByRole('link', { name: 'Add' }))
    expect(await screen.findByText('Add from URL')).toBeTruthy()

    await userEvent.click(screen.getByRole('link', { name: 'Settings' }))
    expect(await screen.findByText('Re-tag all recipes')).toBeTruthy()
  })

  it('routes from the root to first run, without tabs', async () => {
    api.vault.getCurrent.mockResolvedValue(null)
    render(<App />)
    expect(await screen.findByRole('button', { name: 'Choose folder' })).toBeTruthy()
    expect(screen.queryByRole('navigation')).toBeNull()
  })

  it('mounts into #root from the entry point', async () => {
    api.vault.getCurrent.mockResolvedValue(null)
    vi.resetModules()
    document.body.innerHTML = '<div id="root"></div>'
    await import('../main')
    expect(await screen.findByText('Meal Planner')).toBeTruthy()
    document.body.innerHTML = ''
  })
})
