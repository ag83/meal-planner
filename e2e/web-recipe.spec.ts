import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { once } from 'events'
import { readFile } from 'fs/promises'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'

import type { Session } from './helpers'
import {
  closeApp,
  expectLoadedImage,
  filterByPork,
  launchApp,
  openNewVault,
  PORK,
  recipeCards,
  tab
} from './helpers'

const TITLE = 'Свинина с черносливом'

// No canonical link: only the address a redirect ends on can mark /old-recipe as a duplicate.
const RECIPE_PAGE = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8">
    <title>${TITLE}</title>
    <script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Recipe',
      name: TITLE,
      image: '/dish.png',
      recipeIngredient: ['Свинина — 500 г', 'Чернослив — 100 г'],
      recipeInstructions: ['Нарежьте мясо.', 'Тушите 40 минут.']
    })}</script>
  </head>
  <body></body>
</html>`

let server: Server
let origin: string
let requested: string[] = []
let session: Session

test.beforeAll(async () => {
  const dish = await readFile(PORK)
  server = createServer((request, response) => {
    requested.push(request.url ?? '')
    if (request.url === '/recipe') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(RECIPE_PAGE)
    } else if (request.url === '/dish.png') {
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(dish)
    } else if (request.url === '/old-recipe') {
      response.writeHead(302, { Location: '/recipe' }).end()
    } else {
      response.writeHead(404).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

test.afterAll(async () => {
  server.closeAllConnections()
  server.close()
  await once(server, 'close')
})

test.beforeEach(async () => {
  requested = []
  session = await launchApp()
})

test.afterEach(async () => {
  await closeApp(session)
})

const addByUrl = async (page: Page, url: string): Promise<void> => {
  await tab(page, 'Add').click()
  await page.getByPlaceholder('https://…').fill(url)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
}

const progressRow = (page: Page, url: string) =>
  page.getByRole('listitem').filter({ has: page.getByTitle(url, { exact: true }) })

// One add covers fetching, extraction, the image download and the thumbnail, more than the default
// timeout allows for on a machine still busy from the build.
const expectOutcome = (page: Page, url: string, outcome: 'Done' | 'Duplicate'): Promise<void> =>
  expect(progressRow(page, url).getByText(outcome, { exact: true })).toBeVisible({
    timeout: 30_000
  })

// The real call would open the user's browser, so the stub is confirmed in place before any click.
const captureExternalLinks = async ({ app }: Session): Promise<() => Promise<string[]>> => {
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    const stub = async (url: string): Promise<void> => {
      opened.push(url)
    }
    shell.openExternal = stub
    if (shell.openExternal !== stub) throw new Error('shell.openExternal was not replaced')
    Object.assign(globalThis, { openedLinks: opened })
  })
  return () => app.evaluate(() => (globalThis as unknown as { openedLinks: string[] }).openedLinks)
}

test('adds a recipe from a url, shows it, finds it by tag and refuses it twice', async () => {
  test.setTimeout(120_000)
  const recipeUrl = `${origin}/recipe`
  const page = await test.step('choose a vault folder on first run', () => openNewVault(session))
  const porkPill = page.getByRole('button', { name: 'Remove Свинина', exact: true })
  let recipeScreen = ''

  await test.step('add the recipe by its address', async () => {
    await addByUrl(page, recipeUrl)
    await expectOutcome(page, recipeUrl, 'Done')
    expect(requested).toEqual(['/recipe', '/dish.png'])
  })

  await test.step('read it', async () => {
    await progressRow(page, recipeUrl).getByRole('link', { name: 'Open', exact: true }).click()
    await expect(page.getByRole('heading', { name: TITLE, exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Ингредиенты', exact: true })).toBeVisible()
    await expect(page.getByRole('listitem').filter({ hasText: 'Свинина — 500 г' })).toBeVisible()
    await expect(page.getByText('Нарежьте мясо.', { exact: true })).toBeVisible()
    await expect(page.getByTitle('Auto-extracted').filter({ hasText: 'Свинина' })).toBeVisible()
    await expectLoadedImage(page.getByRole('img', { name: TITLE, exact: true }))
    recipeScreen = page.url()
  })

  await test.step('open the original page', async () => {
    const openedLinks = await captureExternalLinks(session)
    await page.getByRole('button', { name: 'Open original', exact: true }).click()
    await expect.poll(openedLinks).toEqual([recipeUrl])
  })

  await test.step('find it by tag', async () => {
    await tab(page, 'Search').click()
    await filterByPork(page)
    // The vault holds one recipe, so the count alone would pass with nothing selected.
    await expect(porkPill).toBeVisible()
    await expect(page.getByText('1 recipe', { exact: true })).toBeVisible()
    await expect(recipeCards(page)).toHaveCount(1)
    await expectLoadedImage(recipeCards(page).locator('img'))
  })

  await test.step('add the same address again', async () => {
    await addByUrl(page, recipeUrl)
    await expectOutcome(page, recipeUrl, 'Duplicate')
  })

  await test.step('add an address that redirects to it', async () => {
    const oldUrl = `${origin}/old-recipe`
    requested = []
    await addByUrl(page, oldUrl)
    await expectOutcome(page, oldUrl, 'Duplicate')
    expect(requested).toEqual(['/old-recipe', '/recipe'])
    await progressRow(page, oldUrl).getByRole('link', { name: 'Open', exact: true }).click()
    await expect(page).toHaveURL(recipeScreen)
  })

  await test.step('still hold a single recipe', async () => {
    await tab(page, 'Search').click()
    await page.getByRole('button', { name: 'Clear all', exact: true }).click()
    await expect(porkPill).toHaveCount(0)
    await expect(page.getByText('1 recipe', { exact: true })).toBeVisible()
    await expect(recipeCards(page)).toHaveCount(1)
  })
})
