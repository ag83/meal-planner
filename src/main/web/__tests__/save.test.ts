import fs from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { IngestProgress } from '../../../shared/types'
import { makeTempDir, paths } from '../../__tests__/electronMock'
import { closeDb, getDb } from '../../db/connection'
import { vaultManager } from '../../vault/manager'
import type { Fetcher } from '../fetch'
import { saveWebRecipe } from '../save'
import { normalizeUrl } from '../url'
import { loadFixture } from './fixtures'

vi.mock('electron', async () => (await import('../../__tests__/electronMock')).electronModule)

// libvips caches open files, which stops Windows from deleting the temp vault.
sharp.cache(false)

const PAGE_URL = 'https://www.gastronom.ru/recipe/7843/ragu-po-provanski'
const DISH_URL = 'https://x.test/dish.jpg'
const IMAGE_ADDRESS = /\.(jpg|png|webp|gif)$/

let gastronom: string
let jpeg: Buffer
let root: string
let vaultPath: string

const picture = (format: 'jpeg' | 'png' | 'webp' | 'gif'): Promise<Buffer> =>
  sharp({ create: { width: 800, height: 600, channels: 3, background: '#a52' } })
    .toFormat(format)
    .toBuffer()

const pageResponse = (html: string, finalUrl?: string): Response => {
  const response = new Response(html, {
    headers: { 'content-type': 'text/html; charset=utf-8' }
  })
  if (finalUrl) Object.defineProperty(response, 'url', { value: finalUrl })
  return response
}

const imageResponse = (data: Buffer, contentType = 'image/jpeg'): Response =>
  new Response(new Uint8Array(data), { headers: { 'content-type': contentType } })

interface Site {
  html?: string
  finalUrl?: string
  image?: () => Response
}

const siteFetcher = ({ html = gastronom, finalUrl, image }: Site = {}) =>
  vi.fn<Fetcher>(async (url) => {
    if (!IMAGE_ADDRESS.test(url)) return pageResponse(html, finalUrl)
    return image ? image() : imageResponse(jpeg)
  })

const recipePage = ({ image = DISH_URL, canonical = '' } = {}): string => {
  const recipe = {
    '@type': 'Recipe',
    name: 'Щи',
    image,
    recipeIngredient: ['Капуста', 'Курица'],
    recipeInstructions: ['Сварить.']
  }
  const link = canonical && `<link rel="canonical" href="${canonical}">`
  return `<html><head>${link}<script type="application/ld+json">${JSON.stringify(recipe)}</script></head><body></body></html>`
}

const save = async (url: string, fetcher: Fetcher = siteFetcher()): Promise<IngestProgress[]> => {
  const events: IngestProgress[] = []
  await saveWebRecipe(getDb(), vaultPath, url, fetcher, (p) => events.push(p))
  return events
}

const statuses = (events: IngestProgress[]): string[] => events.map((e) => e.status)

interface Row {
  id: string
  source_url: string
  ext: string | null
  ingredients: string | null
  steps: string | null
}

const rows = (): Row[] => getDb().prepare('SELECT * FROM recipes').all() as Row[]

const insertSaved = (id: string, sourceUrl: string): void => {
  getDb()
    .prepare(
      "INSERT INTO recipes (id,type,source_url,created_at,updated_at) VALUES (?,'web',?,1,1)"
    )
    .run(id, sourceUrl)
}

const files = async (): Promise<string[]> => [
  ...(await fs.readdir(path.join(vaultPath, 'pictures'))),
  ...(await fs.readdir(path.join(vaultPath, 'thumbs')))
]

beforeAll(async () => {
  gastronom = loadFixture('gastronom')
  jpeg = await picture('jpeg')
})

beforeEach(async () => {
  root = await makeTempDir()
  paths.userData = root
  vaultPath = path.join(root, 'vault')
  await vaultManager.open(vaultPath)
})

afterEach(async () => {
  closeDb()
  sharp.cache(false)
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

describe('saveWebRecipe', () => {
  it('saves a web recipe', async () => {
    const before = Date.now()

    const events = await save(PAGE_URL)

    expect(statuses(events)).toEqual(['fetching', 'extracting', 'image', 'tagging', 'done'])
    expect(events.every((e) => e.source === PAGE_URL)).toBe(true)
    expect(rows()).toHaveLength(1)
    const [row] = rows()
    expect(events.at(-1)?.recipeId).toBe(row.id)
    expect(row).toMatchObject({
      type: 'web',
      source_url: normalizeUrl(PAGE_URL),
      title: 'Рагу по-провански',
      ext: 'jpg',
      sha256: null,
      width: 800,
      height: 600,
      bytes: jpeg.length,
      missing: 0
    })
    expect(row).toHaveProperty('text', expect.stringContaining('Ингредиенты\n• Цукини'))
    expect(JSON.parse(row.ingredients!)).toHaveLength(14)
    expect(JSON.parse(row.steps!)).toHaveLength(4)
    const { created_at, updated_at } = row as Row & { created_at: number; updated_at: number }
    expect(created_at).toBeGreaterThanOrEqual(before)
    expect(updated_at).toBe(created_at)
    await expect(fs.readFile(path.join(vaultPath, 'pictures', `${row.id}.jpg`))).resolves.toEqual(
      jpeg
    )
    const thumb = await sharp(
      await fs.readFile(path.join(vaultPath, 'thumbs', `${row.id}.webp`))
    ).metadata()
    expect(thumb).toMatchObject({ format: 'webp', width: 512 })
    const tags = getDb()
      .prepare('SELECT t.label, rt.source FROM recipe_tags rt JOIN tags t ON t.id = rt.tag_id')
      .all()
    expect(tags).toEqual(
      expect.arrayContaining([
        { label: 'Баклажан', source: 'ocr' },
        { label: 'Кабачок', source: 'ocr' }
      ])
    )
  })

  it('tags the title together with the text', async () => {
    const html = recipePage().replace('"name":"Щи"', '"name":"Печень"')

    await save(PAGE_URL, siteFetcher({ html }))

    const labels = getDb()
      .prepare('SELECT t.label FROM recipe_tags rt JOIN tags t ON t.id = rt.tag_id')
      .pluck()
      .all()
    expect(labels).toContain('Печень')
  })

  it('fetches the link as typed and reads the page against its final address', async () => {
    const fetcher = siteFetcher({
      html: recipePage({ image: 'dish.jpg' }),
      finalUrl: 'https://x.test/moved/shchi/'
    })

    await save('  x.test/old/  ', fetcher)

    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://x.test/old/',
      'https://x.test/moved/shchi/dish.jpg'
    ])
    expect(rows()[0].source_url).toBe('https://x.test/moved/shchi')
  })

  it('stores a recipe without lists as NULL', async () => {
    const html = recipePage().replace('"recipeIngredient":["Капуста","Курица"],', '')

    await save(PAGE_URL, siteFetcher({ html }))

    expect(rows()[0]).toMatchObject({ ingredients: null, steps: '["Сварить."]' })
  })

  it.each([
    ['the same host', 'https://x.test/shchi/', 'https://x.test/shchi'],
    ['a www variant of the host', 'https://www.x.test/shchi', 'https://www.x.test/shchi'],
    ['a relative address', '/shchi?utm_source=a', 'https://x.test/shchi']
  ])('stores a canonical link on %s', async (_case, canonical, stored) => {
    await save('https://x.test/r?id=1', siteFetcher({ html: recipePage({ canonical }) }))

    expect(rows()[0].source_url).toBe(stored)
  })

  it.each([
    ['another host', 'https://other.test/shchi'],
    ['another port', 'https://x.test:8443/shchi'],
    ['the site root', 'https://x.test/'],
    ['a root of slashes', 'https://x.test///'],
    ['the site root with a query', 'https://x.test/?p=1'],
    ['a file', 'file://x.test/shchi'],
    ['a script', 'javascript:alert(1)'],
    ['an ftp server', 'ftp://x.test/shchi'],
    ['not an address', 'https://']
  ])('stores the final address when the canonical link is %s', async (_case, canonical) => {
    const events = await save(
      'https://x.test/r?id=1',
      siteFetcher({ html: recipePage({ canonical }) })
    )

    expect(events.at(-1)?.status).toBe('done')
    expect(rows()[0].source_url).toBe('https://x.test/r?id=1')
  })

  it('reports duplicate before fetching', async () => {
    const fetcher = siteFetcher()
    await save(PAGE_URL, fetcher)
    const calls = fetcher.mock.calls.length

    const events = await save(`${PAGE_URL}?utm_source=x`, fetcher)

    expect(events).toEqual([
      { source: `${PAGE_URL}?utm_source=x`, status: 'duplicate', recipeId: rows()[0].id }
    ])
    expect(fetcher).toHaveBeenCalledTimes(calls)
    expect(fetcher.mock.calls.filter(([url]) => url === PAGE_URL)).toHaveLength(1)
  })

  it.each([
    ['canonical url', { html: recipePage({ canonical: 'https://x.test/shchi' }) }],
    ['final url', { html: recipePage(), finalUrl: 'https://x.test/shchi/' }],
    [
      'final url behind another canonical',
      {
        html: recipePage({ canonical: 'https://x.test/other' }),
        finalUrl: 'https://x.test/shchi'
      }
    ]
  ])('reports duplicate by %s', async (_case, site) => {
    insertSaved('saved', 'https://x.test/shchi')
    const fetcher = siteFetcher(site)

    const events = await save('https://x.test/r?id=1', fetcher)

    expect(statuses(events)).toEqual(['fetching', 'extracting', 'duplicate'])
    expect(events.at(-1)?.recipeId).toBe('saved')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(rows()).toHaveLength(1)
    await expect(files()).resolves.toEqual([])
  })

  it.each([
    ['canonical link', recipePage({ canonical: 'https://x.test/shchi' }), undefined],
    ['redirect', recipePage(), 'https://x.test/moved']
  ])(
    'reports duplicate when a link saved through a %s is added again',
    async (_case, html, finalUrl) => {
      const url = 'https://x.test/r?id=1'
      const fetcher = siteFetcher({ html, finalUrl })
      await save(url, fetcher)

      const events = await save(url, fetcher)

      expect(events.at(-1)).toMatchObject({ status: 'duplicate', recipeId: rows()[0].id })
      expect(rows()).toHaveLength(1)
    }
  )

  it('maps a source_url UNIQUE conflict to duplicate', async () => {
    // With the cache on, as in the app, Windows keeps files that sharp opened by path locked.
    sharp.cache(true)
    const fetcher = siteFetcher({
      image: () => {
        insertSaved('winner', normalizeUrl(PAGE_URL))
        return imageResponse(jpeg)
      }
    })

    const events = await save(PAGE_URL, fetcher)

    expect(statuses(events)).toEqual(['fetching', 'extracting', 'image', 'tagging', 'duplicate'])
    expect(events.at(-1)?.recipeId).toBe('winner')
    expect(rows()).toHaveLength(1)
    await expect(files()).resolves.toEqual([])
  })

  it('removes the image files when the recipe cannot be stored', async () => {
    sharp.cache(true)
    getDb().exec(
      "CREATE TRIGGER refuse BEFORE INSERT ON recipes BEGIN SELECT RAISE(ABORT, 'refused'); END"
    )

    const events = await save(PAGE_URL)

    expect(events.at(-1)).toEqual({ source: PAGE_URL, status: 'error', error: 'refused' })
    expect(rows()).toEqual([])
    await expect(files()).resolves.toEqual([])
  })

  it.each([
    ['download fails', () => new Response(null, { status: 404 })],
    ['response is not an image', () => pageResponse('<p>no</p>')],
    ['file is not readable', () => imageResponse(Buffer.from('not an image'))],
    // The header reads fine, so the picture is written before the thumbnail fails.
    ['file is cut short', () => imageResponse(jpeg.subarray(0, jpeg.length / 2))]
  ])('saves without an image when the image %s', async (_case, image) => {
    sharp.cache(true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    const events = await save(PAGE_URL, siteFetcher({ image }))

    expect(statuses(events)).toEqual(['fetching', 'extracting', 'image', 'tagging', 'done'])
    expect(rows()[0]).toMatchObject({ ext: null, width: 0, height: 0, bytes: 0 })
    expect(warn).toHaveBeenCalledOnce()
    await expect(files()).resolves.toEqual([])
  })

  it('never fetches an image address that is not http', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const fetcher = siteFetcher({ html: recipePage({ image: 'file:///C:/secret.jpg' }) })

    const events = await save(PAGE_URL, fetcher)

    expect(events.at(-1)?.status).toBe('done')
    expect(rows()[0].ext).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('skips the image step for a page without one', async () => {
    const fetcher = siteFetcher({ html: recipePage({ image: '' }) })

    const events = await save(PAGE_URL, fetcher)

    expect(statuses(events)).toEqual(['fetching', 'extracting', 'tagging', 'done'])
    expect(rows()[0]).toMatchObject({ ext: null, width: 0, height: 0, bytes: 0 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each(['png', 'webp'] as const)('keeps a %s image as it is', async (format) => {
    const data = await picture(format)

    await save(PAGE_URL, siteFetcher({ image: () => imageResponse(data, `image/${format}`) }))

    const [row] = rows()
    expect(row.ext).toBe(format)
    await expect(
      fs.readFile(path.join(vaultPath, 'pictures', `${row.id}.${format}`))
    ).resolves.toEqual(data)
  })

  it('re-encodes non jpg/png/webp images', async () => {
    const gif = await picture('gif')

    await save(PAGE_URL, siteFetcher({ image: () => imageResponse(gif, 'image/gif') }))

    const [row] = rows()
    expect(row.ext).toBe('jpg')
    const stored = await fs.readFile(path.join(vaultPath, 'pictures', `${row.id}.jpg`))
    await expect(sharp(stored).metadata()).resolves.toMatchObject({ format: 'jpeg', width: 800 })
    expect(row).toHaveProperty('bytes', stored.length)
  })

  it('turns the transparent parts of a re-encoded image white', async () => {
    const gif = await sharp({
      create: { width: 40, height: 30, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
    })
      .gif()
      .toBuffer()

    await save(PAGE_URL, siteFetcher({ image: () => imageResponse(gif, 'image/gif') }))

    const [row] = rows()
    expect(row.ext).toBe('jpg')
    const stored = await fs.readFile(path.join(vaultPath, 'pictures', `${row.id}.jpg`))
    const { channels } = await sharp(stored).stats()
    expect(channels.map((channel) => channel.min)).toEqual([255, 255, 255])
  })

  it('keeps the transparency of a png, which is stored as downloaded', async () => {
    const png = await sharp({
      create: { width: 40, height: 30, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
    })
      .png()
      .toBuffer()

    await save(PAGE_URL, siteFetcher({ image: () => imageResponse(png, 'image/png') }))

    const [row] = rows()
    expect(row.ext).toBe('png')
    await expect(fs.readFile(path.join(vaultPath, 'pictures', `${row.id}.png`))).resolves.toEqual(
      png
    )
  })

  it.each(['jpeg', 'gif'] as const)(
    'saves the recipe without a picture when a %s has too many pixels',
    async (format) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const huge = await sharp({
        create: { width: 10_000, height: 5_001, channels: 3, background: '#fff' }
      })
        .toFormat(format)
        .toBuffer()

      const events = await save(
        PAGE_URL,
        siteFetcher({ image: () => imageResponse(huge, `image/${format}`) })
      )

      expect(events.at(-1)?.status).toBe('done')
      expect(rows()[0]).toMatchObject({ ext: null, width: 0, height: 0, bytes: 0 })
      await expect(files()).resolves.toEqual([])
    },
    60_000
  )

  it.each([
    ['ftp://x.test/a', 'Only http and https links are supported'],
    ['javascript:alert(1)', 'Only http and https links are supported'],
    ['   ', 'This is not a valid web address'],
    ['exa mple.com/shchi', 'This is not a valid web address']
  ])('reports an error for the link "%s" without fetching', async (url, error) => {
    const fetcher = siteFetcher()

    const events = await save(url, fetcher)

    expect(events).toEqual([{ source: url, status: 'error', error }])
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    [
      'a non-html response',
      async () => new Response('x', { headers: { 'content-type': 'application/pdf' } }),
      'This link is not a web page'
    ],
    [
      'a rejected fetch',
      () => Promise.reject(new Error('net::ERR_NAME_NOT_RESOLVED')),
      'Could not reach the site. Check the address and your connection.'
    ],
    [
      'a dropped connection',
      () => Promise.reject(new Error('net::ERR_CONNECTION_RESET')),
      'Could not reach the site. Check the address and your connection.'
    ],
    [
      'a page without a recipe',
      async () => pageResponse('<html><body></body></html>'),
      'No recipe text found on this page'
    ]
  ])('reports an error for %s', async (_case, fetcher: Fetcher, error) => {
    const events = await save(PAGE_URL, fetcher)

    expect(events.filter((e) => e.status === 'error')).toEqual([
      { source: PAGE_URL, status: 'error', error }
    ])
    expect(events.at(-1)?.status).toBe('error')
    expect(rows()).toEqual([])
    await expect(files()).resolves.toEqual([])
  })

  it('keeps a stored recipe when reporting its success fails', async () => {
    const broken = saveWebRecipe(getDb(), vaultPath, PAGE_URL, siteFetcher(), (p) => {
      if (p.status === 'done') throw new Error('window destroyed')
    })

    await expect(broken).rejects.toThrow('window destroyed')
    expect(rows()).toHaveLength(1)
    await expect(files()).resolves.toHaveLength(2)
  })
})
