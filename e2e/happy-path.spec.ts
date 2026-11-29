import { expect, test } from '@playwright/test'

import type { Session } from './helpers'
import {
  answerNextDialogs,
  closeApp,
  expectLoadedImage,
  filterByPork,
  launchApp,
  openNewVault,
  PORK,
  recipeCards,
  SOUP,
  tab
} from './helpers'

let session: Session

test.beforeEach(async () => {
  session = await launchApp()
})

test.afterEach(async () => {
  await closeApp(session)
})

test('creates a vault, adds recipes and finds one by tag', async () => {
  test.setTimeout(180_000)
  const page = await test.step('choose a vault folder on first run', () => openNewVault(session))
  const cards = recipeCards(page)

  await test.step('add recipe photos', async () => {
    await tab(page, 'Add').click()
    await answerNextDialogs(session.app, [PORK, SOUP])
    await page.getByRole('button', { name: 'Add files', exact: true }).click()
    await expect(page.getByText('2 added', { exact: true })).toBeVisible({ timeout: 120_000 })
  })

  await test.step('see them under search', async () => {
    await tab(page, 'Search').click()
    await expect(page.getByText('2 recipes', { exact: true })).toBeVisible()
    await expect(cards).toHaveCount(2)
    // Counted first: all() does not wait, and a card without a thumbnail has no img to loop over.
    const thumbs = cards.locator('img')
    await expect(thumbs).toHaveCount(2)
    for (const thumb of await thumbs.all()) {
      await expectLoadedImage(thumb)
    }
  })

  await test.step('find a recipe by tag', async () => {
    await filterByPork(page)
    await expect(page.getByText('1 recipe', { exact: true })).toBeVisible()
    await expect(cards).toHaveCount(1)
  })

  await test.step('open the recipe', async () => {
    await cards.click()
    await expect(page.getByRole('complementary')).toContainText('свинины')
    await expect(page.getByTitle('Auto-extracted').filter({ hasText: 'Свинина' })).toBeVisible()
    await expectLoadedImage(page.getByTestId('recipe-main').locator('img'))
  })
})
