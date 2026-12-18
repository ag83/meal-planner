import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { _electron, expect } from '@playwright/test'
import { mkdtemp, rm } from 'fs/promises'
import os from 'os'
import path from 'path'

const IMAGES = path.resolve('ai-service/tests/fixtures/images')
export const PORK = path.join(IMAGES, 'pork-two-column.png')
export const SOUP = path.join(IMAGES, 'mexican-soup-boxed.png')

export interface Session {
  root: string
  app: ElectronApplication
}

export const launchApp = async (): Promise<Session> => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'meal-planner-e2e-'))
  // A private userData keeps the app away from the real config, and so the real vault.
  const app = await _electron.launch({
    args: ['.', `--user-data-dir=${path.join(root, 'userData')}`],
    // The fake cleaner keeps the e2e suite off the real Gemini API.
    env: { ...process.env, MEAL_AI_CLEANER: 'fake' }
  })
  return { root, app }
}

export const closeApp = async ({ root, app }: Session): Promise<void> => {
  await app.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

// Native OS dialogs cannot be driven by Playwright, so the picker answers for the user.
export const answerNextDialogs = (app: ElectronApplication, filePaths: string[]): Promise<void> =>
  app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: picked })
  }, filePaths)

export const openNewVault = async ({ root, app }: Session): Promise<Page> => {
  expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(path.join(root, 'userData'))
  const page = await app.firstWindow()
  await answerNextDialogs(app, [path.join(root, 'vault')])
  await page.getByRole('button', { name: 'Choose folder' }).click()
  await expect(page.getByText('No recipes yet.')).toBeVisible()
  return page
}

// Exact, because "Add" also begins "Add files", "Add folder" and "Add recipes".
export const tab = (page: Page, name: 'Search' | 'Add' | 'Settings'): Locator =>
  page.getByRole('navigation').getByRole('link', { name, exact: true })

export const recipeCards = (page: Page): Locator => page.getByRole('main').getByRole('link')

export const filterByPork = async (page: Page): Promise<void> => {
  await page.getByPlaceholder('Поиск тегов…').fill('свин')
  await page.getByRole('listitem').filter({ hasText: 'Свинина' }).click()
}

export const expectLoadedImage = (image: Locator): Promise<void> =>
  expect(image).not.toHaveJSProperty('naturalWidth', 0)
