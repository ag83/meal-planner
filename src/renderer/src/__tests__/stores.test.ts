// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { RecipeSummary } from '../../../shared/types'
import { recipes, settings, tags, vault } from '../lib/ipc'
import { useIngestStore } from '../stores/useIngestStore'
import { useRecipesStore } from '../stores/useRecipesStore'
import { useSettingsStore } from '../stores/useSettingsStore'
import { useTagFilterStore } from '../stores/useTagFilterStore'
import { aSuggestion, aSummary, installApi } from './helpers'

let api: ReturnType<typeof installApi>['api']
let progress: ReturnType<typeof installApi>['progress']

beforeEach(() => {
  ;({ api, progress } = installApi())
  document.documentElement.className = ''
  useRecipesStore.setState({ items: [], loading: false, loaded: false })
  useSettingsStore.setState({ theme: 'system', loaded: false })
  useTagFilterStore.setState({ selectedTags: [], mode: 'and' })
  useIngestStore.setState(useIngestStore.getInitialState(), true)
})

describe('useRecipesStore', () => {
  it('loads recipes', async () => {
    api.recipes.list.mockResolvedValue([aSummary()])
    await useRecipesStore.getState().load()
    expect(useRecipesStore.getState()).toMatchObject({ items: [aSummary()], loading: false })
  })

  it('stops loading when the call fails', async () => {
    api.recipes.list.mockRejectedValue(new Error('x'))
    await useRecipesStore.getState().load()
    expect(useRecipesStore.getState()).toMatchObject({ items: [], loading: false, loaded: true })
  })

  it('shows loading only before the first load, keeping the items while refreshing', async () => {
    api.recipes.list.mockResolvedValueOnce([aSummary()])
    const first = useRecipesStore.getState().load()
    expect(useRecipesStore.getState()).toMatchObject({ loading: true, loaded: false })
    await first

    let finish!: (items: RecipeSummary[]) => void
    api.recipes.list.mockReturnValueOnce(new Promise((done) => (finish = done)))
    const refresh = useRecipesStore.getState().load()
    expect(useRecipesStore.getState()).toMatchObject({
      items: [aSummary()],
      loading: false,
      loaded: true
    })
    finish([])
    await refresh
    expect(useRecipesStore.getState().items).toEqual([])
  })
})

describe('useSettingsStore', () => {
  const isDark = (): boolean => document.documentElement.classList.contains('dark')

  it('loads settings and follows the system preference', async () => {
    vi.mocked(window.matchMedia).mockReturnValue({ matches: true } as MediaQueryList)
    await useSettingsStore.getState().load()
    expect(useSettingsStore.getState().loaded).toBe(true)
    expect(isDark()).toBe(true)
  })

  it('applies explicit themes on update', async () => {
    await useSettingsStore.getState().update({ theme: 'dark' })
    expect(isDark()).toBe(true)
    await useSettingsStore.getState().update({ theme: 'light' })
    expect(isDark()).toBe(false)
    await useSettingsStore.getState().update({})
    expect(useSettingsStore.getState().theme).toBe('light')
    expect(api.settings.update).toHaveBeenCalledTimes(3)
  })
})

describe('useTagFilterStore', () => {
  it('adds each tag once, removes, switches mode and clears', () => {
    const store = useTagFilterStore.getState()
    store.addTag(aSuggestion())
    store.addTag(aSuggestion())
    store.addTag(aSuggestion({ id: 11 }))
    expect(useTagFilterStore.getState().selectedTags.map((t) => t.id)).toEqual([10, 11])

    store.removeTag(10)
    store.setMode('or')
    expect(useTagFilterStore.getState()).toMatchObject({ mode: 'or' })
    expect(useTagFilterStore.getState().selectedTags).toHaveLength(1)

    store.clear()
    expect(useTagFilterStore.getState().selectedTags).toEqual([])
  })
})

describe('useIngestStore', () => {
  const ingest = () => useIngestStore.getState()
  const rows = () => ingest().items.map((i) => [i.source, i.status, i.error])

  // An add that stays in flight until the test settles it.
  const pending = () => {
    let resolve!: () => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<undefined>((done, fail) => {
      resolve = () => done(undefined)
      reject = fail
    })
    return { promise, resolve, reject }
  }

  const started = (batches: number): Promise<void> =>
    vi.waitFor(() => expect(api.recipes.ingest).toHaveBeenCalledTimes(batches))

  it('subscribes to progress once, on the first add', async () => {
    expect(api.recipes.onProgress).not.toHaveBeenCalled()
    await ingest().addUrl('https://x.test/a')
    await ingest().addFiles(['/in/a.jpg'])
    expect(api.recipes.onProgress).toHaveBeenCalledTimes(1)
  })

  it('upserts progress by source', async () => {
    await ingest().addFiles(['/in/a.jpg', '/in/b.jpg'])
    progress.emit({ source: '/in/a.jpg', status: 'hashing' })
    progress.emit({ source: '/in/b.jpg', status: 'ocr' })
    progress.emit({ source: '/in/a.jpg', status: 'done', recipeId: 'r1' })

    expect(ingest().items).toEqual([
      { source: '/in/a.jpg', status: 'done', recipeId: 'r1', label: 'a.jpg' },
      { source: '/in/b.jpg', status: 'ocr', label: 'b.jpg' }
    ])
  })

  it.each([
    ['C:\\Photos\\IMG_2041.jpg', 'IMG_2041.jpg'],
    ['\\\\nas\\share\\soup.png', 'soup.png'],
    ['/home/me/soup.webp', 'soup.webp'],
    ['https://example.com/recipes/ragu', 'example.com/recipes/ragu'],
    ['HTTP://example.com/recipes/ragu//', 'example.com/recipes/ragu'],
    ['https://example.com/', 'example.com'],
    ['example.com/ragu/', 'example.com/ragu'],
    [
      'www.russianfood.com/r/recipe.php?rid=91134#top',
      'www.russianfood.com/r/recipe.php?rid=91134'
    ],
    ['https://x.test/r/?rid=2', 'x.test/r?rid=2'],
    ['https://x.test/s?q=%D1%89%D0%B8&page=2', 'x.test/s?q=щи&page=2'],
    ['https://x.test/s?q=%EA%E0', 'x.test/s?q=%EA%E0'],
    ['https://example.com/%D1%89%D0%B8', 'example.com/щи'],
    ['https://example.com/%F9%E8', 'example.com/%F9%E8'],
    ['https://', 'https://']
  ])('labels %s as %s', async (source, label) => {
    await ingest().addUrl(source)
    progress.emit({ source, status: 'fetching' })
    expect(ingest().items[0].label).toBe(label)
  })

  it('reloads recipes after adding files and after adding a url', async () => {
    api.recipes.list.mockResolvedValue([aSummary()])
    await ingest().addFiles(['/in/a.jpg'])
    expect(api.recipes.ingest).toHaveBeenCalledWith(['/in/a.jpg'])
    expect(useRecipesStore.getState().items).toEqual([aSummary()])

    await ingest().addUrl('https://x.test/a')
    expect(api.recipes.addFromUrl).toHaveBeenCalledWith('https://x.test/a')
    expect(api.recipes.list).toHaveBeenCalledTimes(2)
  })

  it('does nothing for an empty list of files', async () => {
    await ingest().addFiles([])
    expect(api.recipes.ingest).not.toHaveBeenCalled()
    expect(api.recipes.list).not.toHaveBeenCalled()
    expect(ingest().running).toBe(false)
  })

  it('stays running until every add has settled, in any order', async () => {
    const first = pending()
    const second = pending()
    api.recipes.addFromUrl.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const one = ingest().addUrl('https://x.test/one')
    progress.emit({ source: 'https://x.test/one', status: 'fetching' })
    const two = ingest().addUrl('https://x.test/two')
    expect(ingest().items).toHaveLength(1)

    second.resolve()
    await two
    expect(ingest().running).toBe(true)

    first.resolve()
    await one
    expect(ingest().running).toBe(false)
  })

  it('records a rejected add against every source it did not finish', async () => {
    const add = pending()
    api.recipes.ingest.mockReturnValue(add.promise)
    const done = ingest().addFiles(['/in/a.jpg', '/in/b.jpg', '/in/c.jpg'])
    await started(1)
    progress.emit({ source: '/in/a.jpg', status: 'done', recipeId: 'r1' })
    progress.emit({ source: '/in/b.jpg', status: 'ocr' })
    add.reject(new Error('disk full'))

    await expect(done).resolves.toBeUndefined()
    expect(rows()).toEqual([
      ['/in/a.jpg', 'done', undefined],
      ['/in/b.jpg', 'error', 'disk full'],
      ['/in/c.jpg', 'error', 'disk full']
    ])
    expect(ingest().running).toBe(false)
    expect(api.recipes.list).toHaveBeenCalled()
  })

  it('replaces the result of an earlier add when adding the same source fails', async () => {
    await ingest().addUrl('https://x.test/a')
    progress.emit({ source: 'https://x.test/a', status: 'done', recipeId: 'r1' })
    api.recipes.addFromUrl.mockRejectedValue('No vault open')
    await ingest().addUrl('https://x.test/a')

    expect(rows()).toEqual([['https://x.test/a', 'error', 'No vault open']])
  })

  it('runs photo batches one at a time, staying busy while one waits', async () => {
    const first = pending()
    const second = pending()
    api.recipes.ingest.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const one = ingest().addFiles(['/in/a.jpg'])
    const two = ingest().addFiles(['/in/a.jpg', '/in/b.jpg'])
    const running: boolean[] = []
    const stopWatching = useIngestStore.subscribe((s) => running.push(s.running))
    await started(1)
    progress.emit({ source: '/in/a.jpg', status: 'ocr' })
    expect(api.recipes.ingest).toHaveBeenLastCalledWith(['/in/a.jpg'])

    first.resolve()
    await one
    await started(2)
    expect(api.recipes.ingest).toHaveBeenLastCalledWith(['/in/a.jpg', '/in/b.jpg'])
    expect(running).not.toContain(false)

    second.resolve()
    await two
    stopWatching()
    expect(ingest().running).toBe(false)
  })

  it('starts the next batch after a rejected one', async () => {
    api.recipes.ingest.mockRejectedValueOnce(
      new Error("Error invoking remote method 'recipes:ingest': Error: disk full")
    )
    await Promise.all([ingest().addFiles(['/in/a.jpg']), ingest().addFiles(['/in/b.jpg'])])

    expect(api.recipes.ingest).toHaveBeenLastCalledWith(['/in/b.jpg'])
    expect(rows()).toEqual([['/in/a.jpg', 'error', 'disk full']])
    expect(ingest().running).toBe(false)
  })

  it('judges a queued batch by its own progress, not the batch before it', async () => {
    const first = pending()
    api.recipes.ingest
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error('No vault open'))
    const one = ingest().addFiles(['/in/a.jpg'])
    const two = ingest().addFiles(['/in/a.jpg'])
    await started(1)
    progress.emit({ source: '/in/a.jpg', status: 'done', recipeId: 'r1' })
    first.resolve()
    await Promise.all([one, two])

    expect(rows()).toEqual([['/in/a.jpg', 'error', 'No vault open']])
  })

  it('does not hold a url back behind photo batches', async () => {
    const photos = pending()
    api.recipes.ingest.mockReturnValue(photos.promise)
    const batch = ingest().addFiles(['/in/a.jpg'])
    await ingest().addUrl('https://x.test/a')

    expect(api.recipes.addFromUrl).toHaveBeenCalledWith('https://x.test/a')
    expect(ingest().running).toBe(true)
    photos.resolve()
    await batch
    expect(ingest().running).toBe(false)
  })

  it('dismisses the list', async () => {
    await ingest().addUrl('https://x.test/a')
    progress.emit({ source: 'https://x.test/a', status: 'done' })
    ingest().dismiss()
    expect(ingest().items).toEqual([])
  })
})

describe('ipc facade', () => {
  it('forwards every call to window.api', async () => {
    const callback = vi.fn()
    await Promise.all([
      vault.getCurrent(),
      vault.pick(),
      vault.open('/v'),
      vault.openFolder(),
      recipes.list(),
      recipes.filterByTags([1], 'and'),
      recipes.get('a'),
      recipes.setTag('a', 1, true),
      recipes.delete('a'),
      recipes.pickFiles(),
      recipes.pickFolder(),
      recipes.ingest(['p']),
      recipes.addFromUrl('https://x.test/r'),
      recipes.openSource('a'),
      tags.suggest('к', 3),
      tags.list('user'),
      tags.create({ label: 'a', kind: 'user' }),
      tags.update(1, {}),
      tags.addAlias(1, 'a'),
      tags.removeAlias(1),
      tags.delete(1),
      tags.retagAll(),
      settings.get(),
      settings.update({})
    ])
    recipes.onProgress(callback)

    for (const group of Object.values(api)) {
      for (const method of Object.values(group)) expect(method).toHaveBeenCalled()
    }
    expect(api.recipes.setTag).toHaveBeenCalledWith('a', 1, true)
    expect(api.recipes.addFromUrl).toHaveBeenCalledWith('https://x.test/r')
    expect(api.recipes.openSource).toHaveBeenCalledWith('a')
  })
})
