import { test, expect, type Page } from '@playwright/test'
import { setupLocale } from './helpers'

// The app shell scrolls one element, the content column inside <main>. The document itself must
// never scroll: when something sticks out of the shell, the window grows a second scrollbar next
// to the column's. (The fork keeps its themed scrollbars, so upstream's "no scrollbar drawn"
// checks are not taken.)

async function open(page: Page, path: string, ready: (page: Page) => Promise<void>) {
  await setupLocale(page)
  await page.goto(path)
  await page.waitForLoadState('networkidle')
  await ready(page)
}

const heading = async (page: Page) => {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
}

const mainText = (text: string) => async (page: Page) => {
  await expect(page.getByRole('main').getByText(text).first()).toBeVisible()
}

/** How far the document scrolls past the window, in pixels. */
const documentOverflow = (page: Page) =>
  page.evaluate(() => {
    const root = document.scrollingElement!
    return { down: root.scrollHeight - root.clientHeight, sideways: root.scrollWidth - root.clientWidth }
  })

/** The vertical scroll position of the element inside <main> that scrolls the page content. */
const contentScrollTop = (page: Page) =>
  page.locator('main').evaluate((main) => {
    const scroller = [...main.querySelectorAll<HTMLElement>('*')].find((el) =>
      /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)
    if (!scroller) throw new Error('nothing scrolls inside <main>')
    return scroller.scrollTop
  })

const DESKTOP_PAGES = [
  // The cash-flow diagram's screen-reader table used to stretch the document by its full height.
  ['/budget/spending', async (page: Page) => { await expect(page.getByRole('main').locator('figure table')).toBeAttached() }],
  ['/budget/transactions', mainText('Transactions')],
  ['/', heading],
  ['/accounts', heading],
] as const

test.describe('App shell scrolling (desktop)', () => {
  test.use({ viewport: { width: 1480, height: 900 } })

  for (const [path, ready] of DESKTOP_PAGES) {
    test(`only the content column scrolls on ${path}`, async ({ page }) => {
      await open(page, path, ready)
      expect(await documentOverflow(page)).toEqual({ down: 0, sideways: 0 })
    })
  }

  test('the content column still scrolls with the wheel and the keyboard', async ({ page }) => {
    await open(page, '/budget/spending', DESKTOP_PAGES[0][1])
    const heading = page.getByRole('heading', { level: 1 })
    const box = (await heading.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 200)
    await page.mouse.wheel(0, 400)
    await expect.poll(() => contentScrollTop(page)).toBeGreaterThan(0)

    await page.locator('main').evaluate((main) => main.querySelectorAll<HTMLElement>('*').forEach((el) => { el.scrollTop = 0 }))
    await heading.click()
    await page.keyboard.press('PageDown')
    await expect.poll(() => contentScrollTop(page)).toBeGreaterThan(0)
  })

  test.describe('in a short window', () => {
    test.use({ viewport: { width: 1280, height: 600 } })

    // The sidebar is taller than the window here: it scrolls on its own instead of the document.
    test('the document does not scroll and the account menu stays reachable', async ({ page }) => {
      await open(page, '/budget', heading)
      expect(await documentOverflow(page)).toEqual({ down: 0, sideways: 0 })
      const account = page.getByRole('navigation').getByRole('button', { name: 'Mon compte' })
      await account.scrollIntoViewIfNeeded()
      await expect(account).toBeInViewport({ ratio: 1 })
    })
  })
})
