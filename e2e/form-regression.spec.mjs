/** Verify imported forms at the browser, network, history and collection boundaries. */
import {readFile, truncate, writeFile} from 'node:fs/promises'
import {test, expect} from './fixtures.mjs'
import {click, expectHidden, expectText, expectValue, fill, savedWorkspaceWith, send, storedCollections, openCollections, rowAction} from './panel-helpers.mjs'

const schema = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
const fileRow = {type: 'file', key: 'attachment', src: '/private/old.bin'}
const textRow = {key: 'title', value: 'Draft', description: 'Caption'}
const example = {name: 'Original', body: '{"original":true}', code: 200, status: 'OK'}

/** Import through the native chooser while the collections dialog is open. */
async function importFile(panel, source) {
  const ready = panel.waitForEvent('filechooser')
  await click(panel, '#import-collection')
  const chooser = await ready
  const buffer = Buffer.from(JSON.stringify(source))
  await chooser.setFiles({name: 'forms.json', mimeType: 'application/json', buffer})
}

/** Open one imported request in a fresh extension profile. */
async function openForm({extension, api}, mode, rows, path = '/upload') {
  const panel = await extension.openPanel()
  const body = {mode, [mode]: rows}
  const request = {method: 'POST', url: api.origin + path, body}
  const item = [{name: 'Submit', request, response: [example]}]
  await openCollections(panel)
  await importFile(panel, {info: {schema, name: 'Forms'}, item})
  await click(panel, '[data-open-collection-request]')
  await click(panel, '#body-tab')
  await expectValue(panel, '#body-type', mode)
  return panel
}

/** Wait for the linked request write before reading storage or restarting. */
async function save(panel) {
  await click(panel, '#save-request')
  await expectText(panel, '#collection-save-status', 'Request saved to collection.')
}

/** Make a local file selection with known bytes. */
function upload(name, buffer) {
  return {name, buffer, mimeType: 'application/octet-stream'}
}

/** Parse the exact HTTP payload independently from the extension. */
async function received(api) {
  expect(api.uploads).toHaveLength(1)
  const {bytes, headers} = api.uploads[0]
  const response = new Response(bytes, {headers})
  return response.formData()
}

for (const [label, bytes] of [
  ['binary', Buffer.from([0, 255, 128, 13, 10, 0, 195, 40])],
  ['empty', Buffer.alloc(0)],
  ['large', Buffer.alloc(5 * 1024 * 1024, 0xfe)]
]) {
  test(`sends the ${label} file byte for byte`, async ({extension, api}) => {
    const panel = await openForm({extension, api}, 'formdata', [fileRow])
    const selection = upload('sample.bin', bytes)
    await panel.locator('#fields-rows input[type=file]').setInputFiles(selection)
    await send(panel)
    const data = await received(api)
    const file = data.get('attachment')
    expect(file.name).toBe('sample.bin')
    const actual = Buffer.from(await file.arrayBuffer())
    expect(actual.equals(bytes)).toBe(true)
  })
}

test('places the field type after the key and swaps the value for a file picker', async ({extension, api}) => {
  const panel = await openForm({extension, api}, 'formdata', [textRow])
  await expect(panel.locator('#form-fields .entry-heading span:not(:empty)')).toHaveText(['KEY', 'TYPE', 'VALUE', 'DESCRIPTION'])
  const row = panel.locator('#fields-rows .entry-row')
  const type = row.getByRole('combobox', {name: 'Field type'})
  const value = row.locator('[data-field=value]')
  const key = await row.locator('[data-field=key]').boundingBox()
  const typeCell = await type.boundingBox()
  const valueCell = await value.boundingBox()
  expect(typeCell.x).toBeGreaterThanOrEqual(key.x + key.width - 1)
  expect(valueCell.x).toBeGreaterThanOrEqual(typeCell.x + typeCell.width - 1)
  expect(Math.abs(typeCell.y - key.y)).toBeLessThan(1)
  await type.selectOption('file')
  await expect(value).toBeHidden()
  await row.locator('input[type=file]').setInputFiles([upload('a.bin', Buffer.from('a')), upload('b.bin', Buffer.from('b'))])
  await expect(row.locator('.field-files')).toContainText('a.bin, b.bin')
  await type.selectOption('text')
  await expect(value).toHaveValue('Draft')
  await expect(row.locator('.field-files')).toBeHidden()
  await panel.locator('#body-type').selectOption('urlencoded')
  await expect(type).toBeHidden()
  await expect(value).toBeVisible()
})

test('hides every body editor for GET and HEAD and restores the drafts', async ({extension, api}) => {
  const panel = await openForm({extension, api}, 'formdata', [textRow])
  const form = panel.locator('#form-fields')
  const editor = panel.locator('#json-editor')
  const hint = panel.locator('#body-content-type')
  const method = panel.locator('#request-method')
  const format = panel.locator('#body-type')
  for (const name of ['GET', 'HEAD']) {
    await method.selectOption(name)
    for (const type of ['json', 'text', 'urlencoded', 'formdata']) {
      await format.selectOption(type)
      await expect(form).toBeHidden()
      await expect(editor).toBeHidden()
      await expect(hint).toBeHidden()
      await expect(panel.locator('#body-note')).toContainText(`${name} requests do not send a body.`)
    }
  }
  await method.selectOption('POST')
  await expect(panel.locator('#body-note')).toBeHidden()
  await expect(hint).toBeVisible()
  await expectValue(panel, '#fields-rows [data-field=value]', 'Draft')
  await format.selectOption('json')
  await fill(panel, '#request-body', '{"draft": true}')
  await method.selectOption('GET')
  await expect(editor).toBeHidden()
  await method.selectOption('PUT')
  await expect(editor).toBeVisible()
  await expectValue(panel, '#request-body', '{"draft": true}')
})

test('keeps file order across repeated keys and ignores disabled file fields', async ({extension, api}) => {
  const rows = [{...fileRow, disabled: true}, textRow, fileRow, fileRow]
  const panel = await openForm({extension, api}, 'formdata', rows)
  const inputs = panel.locator('#fields-rows input[type=file]')
  const files = ['a', 'b', 'c'].map((name) => upload(name, Buffer.from(name)))
  await inputs.nth(2).setInputFiles(files.slice(0, 2))
  await inputs.nth(3).setInputFiles(files[2])
  await send(panel)
  const data = await received(api)
  const parts = data.getAll('attachment')
  expect(parts.map((file) => file.name)).toEqual(['a', 'b', 'c'])
  const bodies = await Promise.all(parts.map((file) => file.text()))
  expect(bodies).toEqual(['a', 'b', 'c'])
  expect(data.get('title')).toBe('Draft')
})

test('keeps only upload names in storage and blocks history resend after restart', async ({extension, api}) => {
  let panel = await openForm({extension, api}, 'formdata', [fileRow])
  const bytes = Buffer.from('private-contents-'.repeat(5000))
  const file = upload('actual.bin', bytes)
  await panel.locator('#fields-rows input[type=file]').setInputFiles(file)
  await save(panel)
  await send(panel)
  const storage = await panel.evaluate(() => chrome.storage.local.get(null))
  const serialized = JSON.stringify(storage)
  expect(serialized).toContain('actual.bin')
  expect(serialized).not.toContain('private-contents-')
  expect(serialized).not.toContain('/private/')
  expect(serialized.length).toBeLessThan(bytes.length)
  await extension.restart()
  panel = await extension.openPanel()
  await click(panel, '#show-history')
  await click(panel, '[data-open-history]')
  await click(panel, '#body-tab')
  await expect(panel.locator('#fields-rows')).toContainText('Select again: actual.bin')
  await click(panel, '#send-request')
  await expect(panel.locator('#request-error')).toContainText('Select files')
  expect(api.uploads).toHaveLength(1)
})

for (const mode of ['urlencoded', 'formdata']) {
  test(`${mode} keeps Unicode and repeated fields through a history resend`, async ({extension, api}) => {
    const values = ['🐝+&%', '', '  x  ']
    const rows = values.map((value) => ({key: 'q', value}))
    const panel = await openForm({extension, api}, mode, rows)
    await send(panel)
    await click(panel, '#show-history')
    await click(panel, '[data-open-history]')
    await send(panel)
    expect(api.uploads).toHaveLength(2)
    for (const {bytes, headers} of api.uploads) {
      const response = new Response(bytes, {headers})
      const data = await response.formData()
      expect(data.getAll('q')).toEqual(values)
    }
  })

  test(`${mode} survives saving a text draft and restarting`, async ({extension, api}) => {
    let panel = await openForm({extension, api}, mode, [textRow])
    await panel.locator('#body-type').selectOption('text')
    await fill(panel, '#request-body', 'Raw draft')
    await save(panel)
    await savedWorkspaceWith(panel, 'body', 'Raw draft')
    await extension.restart()
    panel = await extension.openPanel()
    await click(panel, '#body-tab')
    await expectValue(panel, '#request-body', 'Raw draft')
    await panel.locator('#body-type').selectOption(mode)
    await expectValue(panel, '#fields-rows [data-field=value]', 'Draft')
    await panel.locator('#body-type').selectOption('json')
    await expectValue(panel, '#request-body', 'Raw draft')
  })
}

/** Reject collection writes while leaving workspace writes available. */
async function blockCollectionWrites(panel) {
  await panel.evaluate(() => {
    const set = chrome.storage.local.set.bind(chrome.storage.local)
    window.allowWrites = () => { chrome.storage.local.set = set }
    chrome.storage.local.set = (items) => {
      const keys = Object.keys(items)
      if (keys.some((key) => key.startsWith('browsercurl.collection.'))) throw new Error('Storage full')
      return set(items)
    }
  })
}

/** Capture a response with known fields and a non-success status. */
async function saveExample(panel) {
  await send(panel)
  await click(panel, '#docs-tab')
  await fill(panel, '#example-name', 'Teapot')
  await click(panel, '#save-example')
  await expect(panel.locator('#examples summary')).toHaveCount(2)
}

test('retains exact live status, body and headers through a failed save and retry', async ({extension, api}) => {
  const panel = await openForm({extension, api}, 'urlencoded', [textRow], '/status/418')
  await saveExample(panel)
  await fill(panel, '#description', 'Retry notes')
  await blockCollectionWrites(panel)
  await click(panel, '#save-request')
  await expect(panel.locator('#collection-save-status')).toContainText('Could not save')
  const before = await panel.evaluate(storedCollections)
  expect(before.collections[0].requests[0].editor.examples).toEqual([example])
  await panel.evaluate(() => window.allowWrites())
  await save(panel)
  const after = await panel.evaluate(storedCollections)
  const {editor} = after.collections[0].requests[0]
  expect(editor.description).toBe('Retry notes')
  const saved = editor.examples[1]
  expect(saved).toMatchObject({name: 'Teapot', code: 418, status: "I'm a Teapot", body: '{"error":"test status"}'})
  expect(saved.header).toContainEqual({key: 'x-test-response', value: 'preserved'})
})

test('keeps the description dialog open after a write failure and retries without losing text', async ({extension, api}) => {
  const panel = await openForm({extension, api}, 'formdata', [textRow])
  await openCollections(panel)
  await rowAction(panel.locator('.collection-row').first(), 'Description')
  await fill(panel, '#level-notes', 'Pending notes')
  await blockCollectionWrites(panel)
  await click(panel, '#notes-form [type=submit]')
  await expect(panel.locator('#notes-error')).toBeVisible()
  await expectValue(panel, '#level-notes', 'Pending notes')
  await panel.evaluate(() => window.allowWrites())
  await click(panel, '#notes-form [type=submit]')
  await expectHidden(panel, '#notes-dialog')
  const saved = await panel.evaluate(storedCollections)
  expect(saved.collections[0].description).toBe('Pending notes')
})

for (const mode of ['urlencoded', 'formdata']) {
  test(`${mode} survives import, edits, export and reimport through the sidebar`, async ({extension, api}) => {
    const panel = await openForm({extension, api}, mode, [textRow], '/status/418')
    await fill(panel, '#fields-rows [data-field=value]', 'Edited & ready')
    await saveExample(panel)
    await fill(panel, '#description', 'Updated')
    await click(panel, '#examples .example:first-child button')
    await save(panel)
    await openCollections(panel)
    await rowAction(panel.locator('.collection-row').first(), 'Export')
    const ready = panel.waitForEvent('download')
    await click(panel, '#confirm-collection-export')
    const download = await ready
    const path = await download.path()
    const text = await readFile(path, 'utf8')
    const source = JSON.parse(text)
    const exported = source.item[0]
    expect(exported.request.body[mode][0].value).toBe('Edited & ready')
    expect(exported.response).toHaveLength(1)
    expect(exported.response[0].body).toBe('{"error":"test status"}')
    source.info.name = 'Reimport'
    await importFile(panel, source)
    await expect(panel.locator('[data-collection-name]')).toContainText(['Forms', 'Reimport'])
    await panel.locator('[data-open-collection-request]').last().click()
    await click(panel, '#body-tab')
    await expectValue(panel, '#fields-rows [data-field=value]', 'Edited & ready')
    await click(panel, '#docs-tab')
    await expectValue(panel, '#description', 'Updated')
    await expect(panel.locator('#examples summary')).toContainText('Teapot')
    await click(panel, '#examples summary')
    await expect(panel.locator('#examples pre')).toContainText('test status')
  })
}

test('blocks binary examples while preserving imported examples', async ({extension, api}) => {
  const panel = await openForm({extension, api}, 'urlencoded', [], '/binary')
  await send(panel)
  await click(panel, '#docs-tab')
  await expect(panel.locator('#save-example')).toBeDisabled()
  await expect(panel.locator('#examples summary')).toContainText('Original')
})

test('switching from multipart to URL encoding and back restores the file row after reload', async ({extension, api}) => {
  const panel = await openForm({extension, api}, 'formdata', [fileRow])
  await panel.locator('#body-type').selectOption('urlencoded')
  await savedWorkspaceWith(panel, 'bodyType', 'urlencoded')
  await panel.reload()
  await click(panel, '#body-tab')
  await panel.locator('#body-type').selectOption('formdata')
  await expect(panel.locator('#fields-rows')).toContainText('Select again: old.bin')
  await click(panel, '#send-request')
  await expect(panel.locator('#request-error')).toContainText('Select files')
})

test('a 50 MiB upload crosses the Chromium message limit intact', async ({extension, api}, testInfo) => {
  const panel = await openForm({extension, api}, 'formdata', [fileRow])
  const path = testInfo.outputPath('large.bin')
  const size = 50 * 1024 * 1024
  await writeFile(path, '')
  await truncate(path, size)
  const picker = panel.locator('#fields-rows input[type=file]')
  await picker.setInputFiles(path)
  await click(panel, '#send-request')
  await expect(panel.locator('#response-stats')).toBeVisible({timeout: 45000})
  const data = await received(api)
  const file = data.get('attachment')
  expect(file.size).toBe(size)
  const bytes = Buffer.from(await file.arrayBuffer())
  expect(bytes.equals(Buffer.alloc(size))).toBe(true)
})
