/** Search, expand, collapse, row menus, and new requests in the collections dialog. */
import {test, expect} from './fixtures.mjs'
import {click, expectHidden, expectText, expectValue, expectVisible, fill, rowAction, storedCollections} from './panel-helpers.mjs'

/** Import a nested collection through the real file input, then reopen the panel so the tree has its default state. */
async function openNestedCollection(extension) {
  const schema = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
  const request = (name, path) => ({name, request: {method: 'GET', url: `https://example.test${path}`}})
  const audit = {name: 'Audit', item: [request('List entries', '/logs')]}
  const admin = {name: 'Admin', item: [request('Get admin', '/admins/1'), audit]}
  const file = {info: {schema, name: 'Users API'}, item: [admin, request('List users', '/users')]}
  const panel = await extension.openPanel()
  await panel.setViewportSize({width: 400, height: 900})
  await click(panel, '#show-collections')
  const buffer = Buffer.from(JSON.stringify(file))
  await panel.locator('#collection-file').setInputFiles({name: 'users.json', mimeType: 'application/json', buffer})
  await expect(row(panel, 'List entries')).toBeVisible()
  await panel.reload()
  await panel.waitForFunction(() => !document.querySelector('#root').inert)
  await click(panel, '#show-collections')
  await expect(row(panel, 'Users API')).toBeVisible()
  return panel
}

/** Find the row of one named item. */
function row(panel, name) {
  const label = panel.locator('[data-item-name]').getByText(name, {exact: true})
  return panel.locator('.collection-row').filter({has: label})
}

/** Read the names of the rows that the user can see, in order. */
function visibleNames(panel) {
  return panel.locator('.collection-row:visible [data-item-name]')
}

test('collapses all items by default and expands or collapses all of them', async ({extension}) => {
  const panel = await openNestedCollection(extension)
  await expect(visibleNames(panel)).toHaveText(['Users API'])
  await click(panel, '#expand-collections')
  await expect(visibleNames(panel)).toHaveText(['Users API', 'Admin', 'Get admin', 'Audit', 'List entries', 'List users'])
  await click(panel, '#collapse-collections')
  await expect(visibleNames(panel)).toHaveText(['Users API'])
  await panel.getByRole('button', {name: 'Expand Users API', exact: true}).click()
  await expect(visibleNames(panel)).toHaveText(['Users API', 'Admin', 'List users'])
  await click(panel, '#close-collections')
  await click(panel, '#show-collections')
  await expect(visibleNames(panel)).toHaveText(['Users API', 'Admin', 'List users'])
})

test('searches names and URLs, and restores the tree after the search', async ({extension}) => {
  const panel = await openNestedCollection(extension)
  await fill(panel, '#collection-search', 'ENTRIES')
  await expect(visibleNames(panel)).toHaveText(['Users API', 'Admin', 'Audit', 'List entries'])
  await panel.getByRole('button', {name: 'Collapse Admin', exact: true}).click()
  await expect(visibleNames(panel)).toHaveText(['Users API', 'Admin'])
  await fill(panel, '#collection-search', '/admins/1')
  await expect(visibleNames(panel)).toHaveText(['Users API', 'Admin', 'Get admin'])
  await fill(panel, '#collection-search', 'missing')
  await expectText(panel, '#collections-no-match', 'No collection, folder, or request matches “missing”.')
  await panel.locator('#collection-search').press('Escape')
  await expectVisible(panel, '#collections-dialog')
  await expectValue(panel, '#collection-search', '')
  await expect(visibleNames(panel)).toHaveText(['Users API'])
  await fill(panel, '#collection-search', 'list users')
  await row(panel, 'List users').locator('[data-open-collection-request]').click()
  await expectHidden(panel, '#collections-dialog')
  await expectValue(panel, '#request-url', 'https://example.test/users')
})

test('shows a new folder that does not match the active search', async ({extension}) => {
  const panel = await openNestedCollection(extension)
  await fill(panel, '#collection-search', 'audit')
  await row(panel, 'Audit').getByRole('button', {name: 'Add folder', exact: true}).click()
  await fill(panel, '#collection-item-name', 'Reports')
  await click(panel, '#confirm-collection-item')
  await expect(row(panel, 'Reports')).toBeVisible()
  await expectValue(panel, '#collection-search', '')
})

test('starts an unsaved request in a folder and saves it there', async ({extension}) => {
  const panel = await openNestedCollection(extension)
  await click(panel, '#expand-collections')
  await row(panel, 'Audit').getByRole('button', {name: 'Add request', exact: true}).click()
  await expectHidden(panel, '#collections-dialog')
  await expect(panel.locator('#request-url')).toBeFocused()
  await fill(panel, '#request-url', 'https://example.test/new')
  await click(panel, '#save-request')
  await fill(panel, '#save-request-name', 'New entry')
  await click(panel, '#confirm-save-as')
  await expectHidden(panel, '#save-as-dialog')
  const {collections} = await panel.evaluate(storedCollections)
  const audit = collections[0].requests[0].requests[1]
  expect(audit.requests.map((item) => item.editor.name)).toEqual(['List entries', 'New entry'])
})

test('keeps unsaved changes until the user agrees to discard them for a new request', async ({extension}) => {
  const panel = await openNestedCollection(extension)
  await click(panel, '#close-collections')
  await fill(panel, '#request-url', 'https://example.test/unsaved')
  await click(panel, '#show-collections')
  const add = row(panel, 'Users API').getByRole('button', {name: 'Add request', exact: true})
  await add.click()
  await expectText(panel, '#collection-unsaved-message', 'You have unsaved changes. Discard them and start a new request?')
  await click(panel, '#cancel-collection-load')
  await expectHidden(panel, '#collection-unsaved-warning')
  await expectValue(panel, '#request-url', 'https://example.test/unsaved')
  await add.click()
  await click(panel, '#discard-collection-changes')
  await expectHidden(panel, '#collections-dialog')
  await expectValue(panel, '#request-url', '')
})

test('opens the row menu with the keyboard, and Escape closes only the menu', async ({extension}) => {
  const panel = await openNestedCollection(extension)
  const more = row(panel, 'Users API').getByRole('button', {name: 'More actions for Users API', exact: true})
  await more.press('Enter')
  const items = panel.getByRole('menuitem')
  await expect(items).toHaveText(['Description', 'Environments', 'Rename', 'Export', 'Delete'])
  await expect(items.first()).toBeFocused()
  await panel.keyboard.press('ArrowUp')
  await expect(items.last()).toBeFocused()
  await panel.keyboard.press('ArrowDown')
  await expect(items.first()).toBeFocused()
  await panel.keyboard.press('Escape')
  await expectHidden(panel, '#collection-menu')
  await expectVisible(panel, '#collections-dialog')
  await expect(more).toBeFocused()
  await more.click()
  await expectVisible(panel, '#collection-menu')
  await more.click()
  await expectHidden(panel, '#collection-menu')
  await click(panel, '#expand-collections')
  await row(panel, 'List users').locator('.collection-more').click()
  await expect(items).toHaveText(['Environments', 'Rename', 'Delete'])
})

test('keeps the row menu inside a short panel', async ({extension}) => {
  const panel = await openNestedCollection(extension)
  await panel.setViewportSize({width: 320, height: 420})
  await click(panel, '#expand-collections')
  const last = row(panel, 'List users')
  await last.scrollIntoViewIfNeeded()
  await last.locator('.collection-more').click()
  const box = await panel.locator('#collection-menu').boundingBox()
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(320)
  expect(box.y + box.height).toBeLessThanOrEqual(420)
})

test('explains environments in the panel', async ({extension}) => {
  const panel = await openNestedCollection(extension)
  await rowAction(row(panel, 'Users API'), 'Environments')
  await expect(panel.locator('#env-help dl')).toBeHidden()
  await panel.getByText('How environments work').click()
  await expect(panel.locator('#env-help dl')).toContainText('An empty value is skipped.')
})

test('closes the row menu when its row scrolls away', async ({extension}) => {
  const panel = await openNestedCollection(extension)
  await panel.setViewportSize({width: 400, height: 420})
  await click(panel, '#expand-collections')
  await row(panel, 'Users API').locator('.collection-more').click()
  await expectVisible(panel, '#collection-menu')
  await panel.locator('#collections-list').evaluate((list) => { list.scrollTop = 60 })
  await expectHidden(panel, '#collection-menu')
})
