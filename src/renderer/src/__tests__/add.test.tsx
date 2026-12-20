// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { IngestProgress } from '../../../shared/types'
import AddScreen from '../routes/add'
import { useIngestStore } from '../stores/useIngestStore'
import { useRecipesStore } from '../stores/useRecipesStore'
import { installApi } from './helpers'

let api: ReturnType<typeof installApi>['api']
let progress: ReturnType<typeof installApi>['progress']

beforeEach(() => {
  ;({ api, progress } = installApi())
  useIngestStore.setState(useIngestStore.getInitialState(), true)
  useRecipesStore.setState({ items: [], loading: false, loaded: false })
})

afterEach(cleanup)

const renderAdd = (): ReturnType<typeof render> =>
  render(
    <MemoryRouter initialEntries={['/add']}>
      <Routes>
        <Route path="/add" element={<AddScreen />} />
        <Route path="/recipe/:id" element={<p>detail page</p>} />
      </Routes>
    </MemoryRouter>
  )

const field = (): HTMLInputElement => screen.getByPlaceholderText<HTMLInputElement>('https://…')

const button = (name: string): HTMLButtonElement =>
  screen.getByRole<HTMLButtonElement>('button', { name })

const click = (name: string): Promise<void> => userEvent.click(button(name))

const emit = (...events: IngestProgress[]): void => act(() => events.forEach(progress.emit))

const row = (label: string): HTMLElement => screen.getByText(label).closest('li')!

// An add that stays in flight until the test settles it.
const pending = () => {
  let resolve!: () => void
  const promise = new Promise<undefined>((done) => (resolve = () => done(undefined)))
  return { promise, finish: () => act(async () => resolve()) }
}

describe('Add screen', () => {
  it('shows no progress list before anything is added', () => {
    renderAdd()
    expect(screen.getByText('Add from URL')).toBeTruthy()
    expect(screen.queryByText('Progress')).toBeNull()
  })

  it('labels the url field', () => {
    renderAdd()
    expect(screen.getByLabelText('Add from URL')).toBe(field())
  })

  it('adds the trimmed url and empties the field', async () => {
    renderAdd()
    await userEvent.type(field(), '  https://example.com/ragu  ')
    await click('Add')

    expect(api.recipes.addFromUrl).toHaveBeenCalledWith('https://example.com/ragu')
    expect(field().value).toBe('')
  })

  it('adds a url on Enter', async () => {
    renderAdd()
    await userEvent.type(field(), 'example.com/ragu{Enter}')
    expect(api.recipes.addFromUrl).toHaveBeenCalledWith('example.com/ragu')
  })

  it('cannot add an empty url', async () => {
    renderAdd()
    expect(button('Add').disabled).toBe(true)

    await userEvent.type(field(), '   {Enter}')
    expect(button('Add').disabled).toBe(true)
    expect(api.recipes.addFromUrl).not.toHaveBeenCalled()
  })

  it.each([
    ['Add files', 'pickFiles'],
    ['Add folder', 'pickFolder']
  ] as const)('%s ingests the picked photos', async (name, picker) => {
    api.recipes[picker].mockResolvedValue(['/in/a.jpg', '/in/b.png'])
    renderAdd()
    await click(name)

    expect(api.recipes[picker]).toHaveBeenCalled()
    expect(api.recipes.ingest).toHaveBeenCalledWith(['/in/a.jpg', '/in/b.png'])
  })

  it.each(['Add files', 'Add folder'])('%s does nothing when nothing is picked', async (name) => {
    renderAdd()
    await click(name)

    expect(api.recipes.ingest).not.toHaveBeenCalled()
    expect(screen.queryByText('Progress')).toBeNull()
  })

  it('says when a picked folder holds no photos, until the next pick', async () => {
    api.recipes.pickFolder.mockResolvedValueOnce([])
    renderAdd()
    await click('Add folder')
    expect(screen.getByRole('status').textContent).toBe(
      'No JPG, PNG or WebP images in that folder.'
    )
    expect(api.recipes.ingest).not.toHaveBeenCalled()

    await click('Add folder')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('says why a picker failed, until the next pick', async () => {
    api.recipes.pickFolder.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'recipes:pickFolder': Error: EPERM: operation not permitted"
      )
    )
    renderAdd()
    await click('Add folder')
    expect(screen.getByRole('alert').textContent).toBe('EPERM: operation not permitted')

    await click('Add files')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['hashing', 'Hashing…'],
    ['copying', 'Copying…'],
    ['thumbnail', 'Thumbnail…'],
    ['ocr', 'OCR…'],
    ['cleaning', 'Cleaning…'],
    ['tagging', 'Tagging…'],
    ['fetching', 'Fetching…'],
    ['extracting', 'Reading…'],
    ['image', 'Image…']
  ] as const)('labels the %s status, with nothing to open yet', async (status, label) => {
    const add = pending()
    api.recipes.ingest.mockReturnValue(add.promise)
    api.recipes.pickFiles.mockResolvedValue(['C:\\in\\IMG_2041.jpg'])
    renderAdd()
    await click('Add files')
    emit({ source: 'C:\\in\\IMG_2041.jpg', status })

    expect(within(row('IMG_2041.jpg')).getByText(label)).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
    await add.finish()
  })

  it('links finished and duplicate rows to their recipe and sums up', async () => {
    const add = pending()
    api.recipes.ingest.mockReturnValue(add.promise)
    api.recipes.pickFiles.mockResolvedValue(['/in/a.jpg', '/in/b.jpg', '/in/c.jpg'])
    renderAdd()
    await click('Add files')
    expect(screen.getByText('Adding recipes…')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()

    emit(
      { source: '/in/a.jpg', status: 'done', recipeId: 'r1' },
      { source: '/in/b.jpg', status: 'done', recipeId: 'r2' },
      { source: '/in/c.jpg', status: 'duplicate', recipeId: 'r3' }
    )
    await add.finish()

    expect(screen.getByText('2 added, 1 dup')).toBeTruthy()
    expect(within(row('a.jpg')).getByText('Done')).toBeTruthy()
    expect(within(row('c.jpg')).getByText('Duplicate')).toBeTruthy()
    expect(
      screen.getAllByRole('link', { name: 'Open' }).map((a) => a.getAttribute('href'))
    ).toEqual(['/recipe/r1', '/recipe/r2', '/recipe/r3'])

    await userEvent.click(within(row('c.jpg')).getByRole('link', { name: 'Open' }))
    expect(screen.getByText('detail page')).toBeTruthy()
  })

  it('sums up added recipes and dismisses the list', async () => {
    const add = pending()
    api.recipes.ingest.mockReturnValue(add.promise)
    api.recipes.pickFiles.mockResolvedValue(['/in/a.jpg', '/in/b.jpg'])
    renderAdd()
    await click('Add files')
    emit(
      { source: '/in/a.jpg', status: 'done', recipeId: 'r1' },
      { source: '/in/b.jpg', status: 'done', recipeId: 'r2' }
    )
    await add.finish()

    expect(screen.getByText('2 added')).toBeTruthy()
    await click('Dismiss')
    expect(screen.queryByText('a.jpg')).toBeNull()
    expect(screen.queryByText('Progress')).toBeNull()
  })

  it('shows why a url failed', async () => {
    const add = pending()
    api.recipes.addFromUrl.mockReturnValue(add.promise)
    renderAdd()
    await userEvent.type(field(), 'https://example.com/ragu/{Enter}')
    emit({ source: 'https://example.com/ragu/', status: 'error', error: 'HTTP 404' })
    await add.finish()

    const failed = within(row('example.com/ragu'))
    expect(failed.getByText('Error')).toBeTruthy()
    expect(failed.getByText('HTTP 404')).toBeTruthy()
    expect(failed.queryByRole('link')).toBeNull()
    expect(screen.getByText('0 added, 1 err')).toBeTruthy()
  })

  it('turns a rejected add into an error row', async () => {
    api.recipes.addFromUrl.mockRejectedValue(new Error('No vault open'))
    renderAdd()
    await userEvent.type(field(), 'https://example.com/ragu{Enter}')

    const failed = within(row('example.com/ragu'))
    expect(failed.getByText('Error')).toBeTruthy()
    expect(failed.getByText('No vault open')).toBeTruthy()
  })

  it('stays busy and keeps earlier rows while another add is in flight', async () => {
    const first = pending()
    const second = pending()
    api.recipes.addFromUrl.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    renderAdd()
    await userEvent.type(field(), 'https://example.com/one{Enter}')
    emit({ source: 'https://example.com/one', status: 'fetching' })
    await userEvent.type(field(), 'https://example.com/two{Enter}')
    emit({ source: 'https://example.com/two', status: 'fetching' })
    expect(screen.getByText('example.com/one')).toBeTruthy()

    await first.finish()
    expect(screen.getByText('Adding recipes…')).toBeTruthy()
    await second.finish()
    expect(screen.queryByText('Adding recipes…')).toBeNull()
  })

  it('keeps progress while the screen is away', async () => {
    const add = pending()
    api.recipes.addFromUrl.mockReturnValue(add.promise)
    const first = renderAdd()
    await userEvent.type(field(), 'https://example.com/ragu{Enter}')
    emit({ source: 'https://example.com/ragu', status: 'fetching' })
    first.unmount()

    emit({ source: 'https://example.com/ragu', status: 'done', recipeId: 'r1' })
    await add.finish()
    renderAdd()

    expect(within(row('example.com/ragu')).getByText('Done')).toBeTruthy()
    expect(screen.getByText('1 added')).toBeTruthy()
  })
})
