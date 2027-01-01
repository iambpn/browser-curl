/** JSON colors in the request body, the response, and saved examples, and the layout of descriptions and tabs. */
import {test, expect} from './fixtures.mjs'
import {click, expectValue, fill, savedWorkspaceWith, send} from './panel-helpers.mjs'

/** Open the JSON body editor for a method that sends a body. */
async function openBody(extension, api) {
  const panel = await extension.openPanel()
  await panel.setViewportSize({width: 400, height: 900})
  await fill(panel, '#request-url', `${api.origin}/echo`)
  await panel.locator('#request-method').selectOption('POST')
  await click(panel, '#body-tab')
  return panel
}

/** Browser callback for page.evaluate(): compare the text field with the colored text behind it. */
function measureLayers() {
  const field = document.querySelector('#request-body')
  const colors = document.querySelector('.json-colors pre')
  const area = field.getBoundingClientRect()
  const text = colors.getBoundingClientRect()
  return {
    text: colors.textContent === field.value,
    top: text.top - (area.top + field.clientTop - field.scrollTop),
    left: text.left - (area.left + field.clientLeft),
    height: text.height - field.scrollHeight,
    scrolled: field.scrollTop
  }
}

test('colors the JSON body while typing and sends the same text', async ({extension, api}) => {
  const panel = await openBody(extension, api)
  await panel.locator('#request-body').pressSequentially('{"name": "Ada", "age": 36, "admin": false}')
  await expect(panel.locator('.json-colors .json-key')).toHaveText(['"name"', '"age"', '"admin"'])
  await expect(panel.locator('.json-colors .json-string')).toHaveText(['"Ada"'])
  await expect(panel.locator('.json-colors .json-number')).toHaveText(['36'])
  await expect(panel.locator('.json-colors .json-literal')).toHaveText(['false'])
  await send(panel)
  expect(api.requests.at(-1).body).toBe('{"name": "Ada", "age": 36, "admin": false}')
  await expect(panel.locator('#response-content .json-key').first()).toBeVisible()
  await panel.locator('#response-format').selectOption('raw')
  await expect(panel.locator('#response-content .json-key').first()).toBeVisible()
  await click(panel, '#docs-tab')
  await fill(panel, '#example-name', 'Created')
  await click(panel, '#save-example')
  await panel.locator('#examples summary').click()
  await expect(panel.locator('#examples .json-key').first()).toBeVisible()
})

for (const type of ['json', 'text']) {
  test(`types in the empty ${type} body after a mouse click`, async ({extension, api}) => {
    const panel = await openBody(extension, api)
    await panel.locator('#body-type').selectOption(type)
    const body = panel.locator('#request-body')
    await body.click()
    await expect(body).toBeFocused()
    await panel.keyboard.type('{"a": 1}')
    await expect(body).toHaveValue('{"a": 1}')
    await body.fill('')
    await click(panel, '#request-url')
    await body.click()
    await panel.keyboard.type('second')
    await expect(body).toHaveValue('second')
  })
}

test('keeps the colored text on top of the typed text when lines wrap and scroll', async ({extension, api}) => {
  const panel = await openBody(extension, api)
  const rows = Array.from({length: 40}, (_, index) => ({id: index, text: 'long words '.repeat(12), token: 'x'.repeat(90)}))
  await fill(panel, '#request-body', JSON.stringify(rows, null, 2))
  await panel.locator('#request-body').evaluate((field) => { field.scrollTop = 700 })
  await expect.poll(async () => (await panel.evaluate(measureLayers)).top).toBeCloseTo(0, 0)
  const layers = await panel.evaluate(measureLayers)
  expect(layers.text).toBe(true)
  expect(layers.scrolled).toBe(700)
  expect(Math.abs(layers.left)).toBeLessThan(1)
  expect(Math.abs(layers.height)).toBeLessThan(2)
})

test('shows plain text for text bodies, disabled bodies, and very long JSON', async ({extension, api}) => {
  const panel = await openBody(extension, api)
  const body = panel.locator('#request-body')
  await body.fill('{"a": 1}')
  await expect(body).toHaveClass(/has-json-colors/)
  await panel.locator('#body-type').selectOption('text')
  await expect(body).not.toHaveClass(/has-json-colors/)
  await panel.locator('#body-type').selectOption('json')
  await expect(body).toHaveClass(/has-json-colors/)
  await panel.locator('#request-method').selectOption('GET')
  await expect(body).not.toHaveClass(/has-json-colors/)
  await panel.locator('#request-method').selectOption('POST')
  await body.fill(JSON.stringify('x'.repeat(30_001)))
  await expect(body).not.toHaveClass(/has-json-colors/)
})

test('edits a multiline description in its column and restores it', async ({extension, api}) => {
  const panel = await openBody(extension, api)
  await click(panel, '#params-tab')
  await fill(panel, '#params-rows [data-field="key"]', 'page')
  const description = panel.locator('#params-rows [data-field="description"]')
  await description.fill('Page number\nstarts at one')
  await click(panel, '#request-url')
  const heights = await panel.locator('#params-rows .entry-row').evaluateAll((rows) => rows.map((row) => row.offsetHeight))
  expect(heights[0]).toBeLessThan(40)
  await savedWorkspaceWith(panel, 'url', `${api.origin}/echo?page=`)
  await panel.reload()
  await expectValue(panel, '#params-rows [data-field="description"]', 'Page number\nstarts at one')
})

test('places the Docs and Settings icons at the right edge', async ({extension}) => {
  const panel = await extension.openPanel()
  await panel.setViewportSize({width: 420, height: 900})
  const list = await panel.locator('.request-tabs').boundingBox()
  const docs = await panel.locator('#docs-tab').boundingBox()
  const settings = await panel.locator('#protocol-tab').boundingBox()
  expect(Math.abs(list.x + list.width - (settings.x + settings.width))).toBeLessThan(1)
  expect(settings.x - (docs.x + docs.width)).toBeLessThan(5)
})

test('keeps the request description at its first size or taller', async ({extension}) => {
  const panel = await extension.openPanel()
  await click(panel, '#docs-tab')
  const description = panel.locator('#description')
  const first = await description.boundingBox()
  await description.evaluate((field) => { field.style.height = '10px' })
  const smallest = await description.boundingBox()
  expect(Math.abs(smallest.height - first.height)).toBeLessThan(2)
  await expect(description).toHaveCSS('resize', 'vertical')
  await description.evaluate((field) => { field.style.height = '200px' })
  expect((await description.boundingBox()).height).toBe(200)
})

test('deletes a closed example with its icon', async ({extension, api}) => {
  const panel = await extension.openPanel()
  await fill(panel, '#request-url', `${api.origin}/echo`)
  await send(panel)
  await click(panel, '#docs-tab')
  for (const name of ['First', 'Second']) {
    await fill(panel, '#example-name', name)
    await click(panel, '#save-example')
  }
  await panel.getByRole('button', {name: 'Delete example First', exact: true}).click()
  await expect(panel.locator('#examples summary')).toHaveText(['Second · 200 OK'])
  await expect(panel.locator('#examples details')).not.toHaveAttribute('open')
})
