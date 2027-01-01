/** Verify each protocol setting in the real extension, against the requests that the local server receives. */
import {readFile} from 'node:fs/promises'
import {test, expect} from './fixtures.mjs'
import {TestHttpServer} from './http-server.mjs'
import {
  addEntry, click, echoedRequest, expectHidden, expectText, expectValue, expectVisible, fill, openCollections, rowAction,
  savedWorkspaceWith, send, storedCollections, storedHistory, storedWorkspace
} from './panel-helpers.mjs'

const schema = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'

/** Build a server address that redirects to the target with the given status. */
function redirectUrl(api, target, status = 302) {
  return `${api.origin}/redirect-to?status=${status}&to=${encodeURIComponent(target)}`
}

/** Return the same server under another host name, so the browser treats it as another origin. */
function otherHost(api) {
  return api.origin.replace('127.0.0.1', 'localhost')
}

/** Select a value in one of the Settings tab's lists. An empty value selects the default. */
async function choose(panel, selector, value) {
  await click(panel, '#protocol-tab')
  await panel.locator(selector).selectOption(value)
}

/** Send and wait for an error message, because no response arrives. */
async function sendForError(panel) {
  await click(panel, '#send-request')
  await expectVisible(panel, '#request-error')
  await expectText(panel, '#send-request', 'Send')
}

/** Remove the requests that the server recorded and return them. */
function takeRequests(api) {
  return api.requests.splice(0)
}

/** Import a collection file through the real file chooser. */
async function importCollection(panel, source) {
  await openCollections(panel)
  const ready = panel.waitForEvent('filechooser')
  await click(panel, '#import-collection')
  const chooser = await ready
  await chooser.setFiles({name: 'api.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(source))})
  await expectVisible(panel, '#collection-import-notice')
}

/** Export the only collection through the real download and return its data. */
async function exportCollection(panel) {
  await openCollections(panel)
  await rowAction(panel.locator('.collection-row').first(), 'Export')
  const ready = panel.waitForEvent('download')
  await click(panel, '#confirm-collection-export')
  const download = await ready
  return JSON.parse(await readFile(await download.path(), 'utf8'))
}

/** Keep every value through import, storage, a restart, and export, and show the ones without effect. */
async function keptSettings({extension, api}) {
  const requestSettings = {
    strictSSL: false, disableCookies: true, disableBodyPruning: true, protocolVersion: 'http2', maxRedirects: 4,
    tlsDisabledProtocols: ['TLSv1', 'TLSv1_1'], disabledSystemHeaders: {'content-length': true, accept: true},
    futureSetting: {nested: [1, null, {empty: ''}], off: false}
  }
  const folderSettings = {insecureHTTPParser: true, followOriginalHttpMethod: true}
  const collectionSettings = {followRedirects: false, tlsCipherSelection: []}
  let panel = await extension.openPanel()
  await importCollection(panel, {
    info: {name: 'Kept API', schema}, protocolProfileBehavior: collectionSettings,
    item: [{
      name: 'Folder', protocolProfileBehavior: folderSettings,
      item: [{name: 'Kept', protocolProfileBehavior: requestSettings, request: {method: 'GET', url: `${api.origin}/echo`}}]
    }]
  })
  const warnings = panel.locator('#collection-import-warnings li')
  await expect(warnings).toHaveCount(8)
  await expect(warnings.first()).toHaveText('The protocol setting tlsCipherSelection is kept for export but not applied for: Kept API.')
  await expect(panel.locator('#collection-import-warnings')).not.toContainText('followRedirects')
  await expect(panel.locator('#collection-import-warnings')).not.toContainText('maxRedirects')
  await expect(panel.locator('#collection-import-warnings')).not.toContainText('disableCookies')
  await click(panel, '[data-open-collection-request]')
  await click(panel, '#protocol-tab')
  const unapplied = panel.locator('#unapplied-settings-list li')
  await expect(unapplied).toHaveCount(8)
  await expect(unapplied.filter({hasText: 'strictSSL: false'})).toContainText('not applied')
  await expect(unapplied.filter({hasText: 'insecureHTTPParser'})).toContainText('Set by “Folder”.')
  await expect(unapplied.filter({hasText: 'tlsCipherSelection'})).toContainText('Set by “Kept API”.')
  await expect(panel.locator('#follow-redirects option').first()).toHaveText('Inherited: Off')
  await expectText(panel, '[data-setting-source="followOriginalHttpMethod"]', 'Set by “Folder”.')
  await click(panel, '#save-request')
  await expectText(panel, '#collection-save-status', 'Request saved to collection.')
  await extension.restart()
  panel = await extension.openPanel()
  const file = await exportCollection(panel)
  expect(file.protocolProfileBehavior).toEqual(collectionSettings)
  expect(file.item[0].protocolProfileBehavior).toEqual(folderSettings)
  expect(file.item[0].item[0].protocolProfileBehavior).toEqual(requestSettings)
}
test('keeps imported protocol settings through storage, a restart, and export, and marks the ones not applied', keptSettings)

/** Stop at the redirect, show its status and target, and reopen the same result from history. */
async function redirectsOff({extension, api}) {
  const panel = await extension.openPanel()
  await fill(panel, '#request-url', redirectUrl(api, '/echo?end=1'))
  await send(panel)
  expect(takeRequests(api)).toHaveLength(2)

  await choose(panel, '#follow-redirects', 'false')
  await send(panel)
  expect(takeRequests(api)).toHaveLength(1)
  await expectText(panel, '#response-status', '302 Found')
  await expect(panel.locator('#response-note')).toContainText(`The server redirects to ${api.origin}/echo?end=1.`)
  await expect(panel.locator('#response-content')).toContainText('the browser does not provide the body of a redirect')
  await click(panel, '#response-headers-tab')
  await expect(panel.locator('#response-headers-panel')).toContainText('location: /echo?end=1')
  await expect(panel.locator('#response-headers-panel')).toContainText('x-redirect-header: visible')

  await fill(panel, '#request-url', redirectUrl(api, `${otherHost(api)}/echo`, 307))
  await send(panel)
  await expectText(panel, '#response-status', '307 Temporary Redirect')
  await fill(panel, '#request-url', redirectUrl(api, 'myapp://callback?code=1'))
  await send(panel)
  await expect(panel.locator('#response-note')).toContainText('The server redirects to myapp://callback?code=1.')
  expect(takeRequests(api)).toHaveLength(2)

  await click(panel, '#clear-request')
  await click(panel, '#show-history')
  await panel.locator('[data-open-history]').first().click()
  await expect(panel.locator('#response-note')).toContainText('myapp://callback?code=1')
  await expectValue(panel, '#follow-redirects', 'false')
  await fill(panel, '#request-url', `${api.origin}/echo`)
  await send(panel)
  await expectText(panel, '#response-status', '200 OK')
}
test('stops at a redirect and shows its status and target when redirects are off', redirectsOff)

/** Apply every redirect rule to an address with a raw é that is not UTF-8. The other server differs only in its port. */
async function rawRedirectAddress({extension, api}) {
  const other = new TestHttpServer()
  await other.start()
  try {
    const panel = await extension.openPanel()
    await panel.locator('#request-method').selectOption('POST')
    await click(panel, '#body-tab')
    await fill(panel, '#request-body', '{"a":1}')
    await fill(panel, '#request-url', `${api.origin}/redirect-raw?encoding=latin1&to=${other.origin}/echo`)
    await addEntry(panel, 'headers', 'Cookie', 'session=secret')
    await addEntry(panel, 'headers', 'Authorization', 'Bearer secret')
    await addEntry(panel, 'headers', 'X-Custom', 'kept')
    await click(panel, '#auth-tab')
    await panel.locator('#auth-type').selectOption('api-key')
    await fill(panel, '#api-key-name', 'X-Key')
    await fill(panel, '#api-key-value', 'key-secret')
    await send(panel)
    const [first] = takeRequests(api)
    expect([first.headers.authorization, first.headers.cookie, first.headers['x-key']]).toEqual(['Bearer secret', 'session=secret', 'key-secret'])
    const [target] = takeRequests(other)
    expect([target.method, target.url, target.body, target.headers['x-custom']]).toEqual(['GET', '/echo?name=%E9', '', 'kept'])
    expect([target.headers.authorization, target.headers.cookie, target.headers['x-key']]).toEqual([undefined, undefined, undefined])
    await expect(panel.locator('#response-note')).toContainText(`Cookie, X-Key, and Authorization were not sent to ${other.origin}`)

    await choose(panel, '#follow-redirects', 'false')
    await send(panel)
    await expect(panel.locator('#response-note')).toContainText(`The server redirects to ${other.origin}/echo?name=%E9.`)
    await choose(panel, '#follow-redirects', '')
    await fill(panel, '#max-redirects', '0')
    await sendForError(panel)
    await expect(panel.locator('#request-error')).toContainText('Stopped after 0 redirects')
    expect(takeRequests(other)).toEqual([])
    await fill(panel, '#max-redirects', '')
    await fill(panel, '#request-url', `${api.origin}/redirect-raw?encoding=utf8&to=${other.origin}/echo`)
    await send(panel)
    expect(takeRequests(other).map(({url}) => url)).toEqual(['/echo?name=%C3%A9'])
  } finally {
    await other.close()
  }
}
test('applies every redirect rule to an address that is not UTF-8', rawRedirectAddress)

/** Name a missing Authorization header after a return to the first server, and after a failed redirect. */
async function withheldNotes({extension, api}) {
  const stopped = new TestHttpServer()
  await stopped.start()
  await stopped.close()
  const panel = await extension.openPanel()
  const returning = redirectUrl(api, `${api.origin}/echo`).replace(api.origin, otherHost(api))
  await fill(panel, '#request-url', redirectUrl(api, returning))
  await addEntry(panel, 'headers', 'Authorization', 'Bearer secret')
  await send(panel)
  expect(takeRequests(api).map(({headers}) => headers.authorization)).toEqual(['Bearer secret', undefined, undefined])
  await expect(panel.locator('#response-note')).toContainText(`Authorization was not sent to ${otherHost(api)}`)

  await fill(panel, '#request-url', redirectUrl(api, `${stopped.origin}/`))
  await sendForError(panel)
  const note = `No response received. Authorization was not sent to ${stopped.origin}, because the redirect changed the host, port, or protocol.`
  await expectText(panel, '#response-note', note)
  await expect(panel.locator('#request-error')).toContainText(`Could not connect to ${stopped.origin}/.`)
  await click(panel, '#clear-request')
  await click(panel, '#show-history')
  await panel.locator('[data-open-history]').first().click()
  await expectText(panel, '#response-note', note)
}
test('names a missing Authorization header after a returning redirect and after a failed one', withheldNotes)

/** Count the requests that reach the server before the send stops. */
async function maximumRedirects({extension, api}) {
  const panel = await extension.openPanel()
  await fill(panel, '#request-url', `${api.origin}/loop`)
  await click(panel, '#protocol-tab')
  await fill(panel, '#max-redirects', '3')
  await sendForError(panel)
  expect(takeRequests(api).map(({url}) => url)).toEqual(['/loop', '/loop?count=1', '/loop?count=2', '/loop?count=3'])
  await expectText(
    panel, '#request-error',
    `Stopped after 3 redirects, the maximum for this request. The next redirect goes to ${api.origin}/loop?count=4.`
  )
  await fill(panel, '#max-redirects', '0')
  await sendForError(panel)
  expect(takeRequests(api)).toHaveLength(1)
  await fill(panel, '#max-redirects', '12')
  await panel.locator('#max-redirects').pressSequentially('x-')
  await expectValue(panel, '#max-redirects', '12')
  await fill(panel, '#request-url', redirectUrl(api, '/echo?end=1'))
  await fill(panel, '#max-redirects', '1')
  await send(panel)
  expect((await echoedRequest(panel)).url).toBe('/echo?end=1')
}
test('stops with a clear message after the maximum number of redirects', maximumRedirects)

/** Compare the method, body, and Content-Type at the server before and after the setting. */
async function originalMethod({extension, api}) {
  const panel = await extension.openPanel()
  await panel.locator('#request-method').selectOption('POST')
  await click(panel, '#body-tab')
  await fill(panel, '#request-body', '{"kept":"é"}')
  for (const status of [301, 302, 303]) {
    await choose(panel, '#keep-method', '')
    await fill(panel, '#request-url', redirectUrl(api, '/echo', status))
    await send(panel)
    const [, before] = takeRequests(api)
    expect([before.method, before.body, before.headers['content-type']]).toEqual(['GET', '', undefined])
    await choose(panel, '#keep-method', 'true')
    await send(panel)
    const [first, after] = takeRequests(api)
    expect([after.method, after.body, after.headers['content-type']]).toEqual(['POST', '{"kept":"é"}', 'application/json'])
    expect(after.headers['content-length']).toBe(first.headers['content-length'])
  }
}
test('keeps POST and its body after 301, 302, and 303 redirects', originalMethod)

/** Send a large upload again after a redirect, and compare every byte. */
async function repeatedUpload({extension, api}) {
  const panel = await extension.openPanel()
  await panel.locator('#request-method').selectOption('POST')
  await fill(panel, '#request-url', redirectUrl(api, '/upload', 302))
  await click(panel, '#body-tab')
  await panel.locator('#body-type').selectOption('formdata')
  await panel.locator('#fields-rows [data-field="key"]').fill('attachment')
  await panel.locator('#fields-rows select.field-type').selectOption('file')
  const bytes = Buffer.alloc(5 * 1024 * 1024, Buffer.from([0, 255, 13, 10, 195]))
  await panel.locator('#fields-rows input[type=file]').setInputFiles({name: 'a.bin', mimeType: 'application/octet-stream', buffer: bytes})
  await choose(panel, '#keep-method', 'true')
  await send(panel)
  await expectText(panel, '#response-status', '201 Created')
  expect(api.uploads).toHaveLength(1)
  const [upload] = api.uploads
  const form = await new Response(upload.bytes, {headers: upload.headers}).formData()
  const file = Buffer.from(await form.get('attachment').arrayBuffer())
  expect(file.equals(bytes)).toBe(true)
}
test('sends a complete file upload again after a redirect', repeatedUpload)

/** Send Authorization to another host only after the user turns the setting on. Never send other credentials there. */
async function crossHostCredentials({extension, api}) {
  const panel = await extension.openPanel()
  await fill(panel, '#request-url', redirectUrl(api, `${otherHost(api)}/echo`))
  await addEntry(panel, 'headers', 'Cookie', 'session=secret')
  await addEntry(panel, 'headers', 'Authorization', 'Bearer secret')
  await click(panel, '#auth-tab')
  await panel.locator('#auth-type').selectOption('api-key')
  await fill(panel, '#api-key-name', 'X-Key')
  await fill(panel, '#api-key-value', 'key-secret')
  await click(panel, '#protocol-tab')
  await expectText(panel, '#keep-authorization-warning', 'Warning: this can expose your token to another server.')
  await fill(panel, '#max-redirects', '5')
  await send(panel)
  const [first, before] = takeRequests(api)
  expect([first.headers.authorization, first.headers.cookie, first.headers['x-key']]).toEqual(['Bearer secret', 'session=secret', 'key-secret'])
  expect(before.headers.host).toBe(new URL(otherHost(api)).host)
  expect([before.headers.authorization, before.headers.cookie, before.headers['x-key']]).toEqual([undefined, undefined, undefined])
  await choose(panel, '#keep-authorization', 'true')
  await send(panel)
  const [, after] = takeRequests(api)
  expect([after.headers.authorization, after.headers.cookie, after.headers['x-key']]).toEqual(['Bearer secret', undefined, undefined])
  await fill(panel, '#request-url', redirectUrl(api, '/echo'))
  await choose(panel, '#keep-authorization', '')
  await send(panel)
  const [, sameHost] = takeRequests(api)
  expect([sameHost.headers.authorization, sameHost.headers.cookie, sameHost.headers['x-key']]).toEqual(['Bearer secret', 'session=secret', 'key-secret'])
}
test('sends Authorization to another host only when the setting is on, and never sends other credentials', crossHostCredentials)

/** Compare the Referer header of the redirected request before and after the setting. */
async function referrerOnce({extension, api}) {
  const panel = await extension.openPanel()
  await fill(panel, '#request-url', redirectUrl(api, redirectUrl(api, '/echo')))
  const value = 'https://referrer.example.test/from'
  await addEntry(panel, 'headers', 'Referer', value)
  await send(panel)
  const second = redirectUrl(api, '/echo')
  const addresses = [value, redirectUrl(api, second), second]
  expect(takeRequests(api).map(({headers}) => headers.referer)).toEqual(addresses)
  await choose(panel, '#remove-referrer', 'true')
  await send(panel)
  expect(takeRequests(api).map(({headers}) => headers.referer)).toEqual([value, undefined, undefined])
  await fill(panel, '#request-url', redirectUrl(api, `${otherHost(api)}/echo`))
  await choose(panel, '#remove-referrer', 'false')
  await send(panel)
  expect(takeRequests(api).map(({headers}) => headers.referer)).toEqual([value, `${api.origin}/redirect-to`])
}
test('sends the previous address as Referer after a redirect, or only the first Referer when the setting is on', referrerOnce)

/** Protect an API key and keep a typed User-Agent on another host, without any setting. */
async function redirectWithoutSettings({extension, api}) {
  const panel = await extension.openPanel()
  const target = otherHost(api)
  await fill(panel, '#request-url', redirectUrl(api, `${target}/echo`))
  await click(panel, '#auth-tab')
  await panel.locator('#auth-type').selectOption('api-key')
  await fill(panel, '#api-key-name', 'X-Key')
  await fill(panel, '#api-key-value', 'key-secret')
  await addEntry(panel, 'headers', 'User-Agent', 'typed/1')
  await addEntry(panel, 'headers', 'X-Custom', 'kept')
  await addEntry(panel, 'headers', 'Cookie', 'session=secret')
  await send(panel)
  const received = takeRequests(api).map(({headers}) => [
    headers['x-key'], headers.cookie, headers['user-agent'], headers['x-custom']
  ])
  expect(received).toEqual([['key-secret', 'session=secret', 'typed/1', 'kept'], [undefined, undefined, 'typed/1', 'kept']])
  const note = `Typed Cookie and X-Key were not sent to ${target}, because the redirect changed the host, port, or protocol.`
  await expectText(panel, '#response-note', note)
  await fill(panel, '#request-url', redirectUrl(api, '/echo'))
  await send(panel)
  expect(takeRequests(api).map(({headers}) => headers['x-key'])).toEqual(['key-secret', 'key-secret'])
  await expectHidden(panel, '#response-note')
}
test('protects an API key, keeps User-Agent, and names withheld headers after a redirect without settings', redirectWithoutSettings)

/** Show a connection failure at once, although a redirect setting is on. The fastest of three sends must be quick. */
async function promptFailure({extension}) {
  const stopped = new TestHttpServer()
  await stopped.start()
  await stopped.close()
  const panel = await extension.openPanel()
  await fill(panel, '#request-url', `${stopped.origin}/`)
  await click(panel, '#protocol-tab')
  await fill(panel, '#max-redirects', '5')
  const durations = []
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const startedAt = Date.now()
    await sendForError(panel)
    durations.push(Date.now() - startedAt)
  }
  await expect(panel.locator('#request-error')).toContainText(`Could not connect to ${stopped.origin}/.`)
  expect(Math.min(...durations)).toBeLessThan(900)
}
test('shows a connection failure without a delay when a redirect setting is on', promptFailure)

/** Cancel while the server holds the request that follows a redirect. */
async function cancelChain({extension, api}) {
  const panel = await extension.openPanel()
  await fill(panel, '#request-url', redirectUrl(api, `${otherHost(api)}/hold/chain`))
  await click(panel, '#protocol-tab')
  await fill(panel, '#max-redirects', '5')
  await click(panel, '#send-request')
  await expect.poll(() => api.held.has('/hold/chain')).toBe(true)
  await click(panel, '#send-request')
  await expectText(panel, '#request-error', 'Request canceled.')
  await expect.poll(() => api.closedResponses.has('/hold/chain')).toBe(true)
}
test('cancels a request while it waits after a redirect', cancelChain)

/** Cancel at once while the request waits for an earlier request to the same host. */
async function cancelWaiting({extension, api}) {
  const first = await extension.openPanel()
  await fill(first, '#request-url', `${api.origin}/hold/first`)
  await click(first, '#send-request')
  await expect.poll(() => api.held.has('/hold/first')).toBe(true)
  const second = await extension.openPanel()
  await click(second, '#clear-request')
  await fill(second, '#request-url', `${api.origin}/echo`)
  await click(second, '#send-request')
  await expectText(second, '#send-request', 'Cancel')
  await click(second, '#send-request')
  await expectText(second, '#request-error', 'Request canceled.')
  expect(api.held.has('/hold/first')).toBe(true)
  api.release('/hold/first')
  await expectText(first, '#response-status', '200 OK')
  expect(takeRequests(api).map(({url}) => url)).toEqual(['/hold/first'])
}
test('cancels a request at once while it waits for an earlier one to the same host', cancelWaiting)

/** Restore the settings from the draft, a collection request, and history, also after a browser restart. */
async function persistence({extension, api}) {
  let panel = await extension.openPanel()
  await fill(panel, '#request-url', `${api.origin}/echo`)
  await choose(panel, '#follow-redirects', 'false')
  await choose(panel, '#keep-method', 'true')
  await fill(panel, '#max-redirects', '7')
  await panel.locator('#automatic-headers input[value="accept-encoding"]').check()
  await send(panel)
  await expectText(panel, '#settings-count', '4')
  const expected = {
    followRedirects: false, followOriginalHttpMethod: true, maxRedirects: 7, disabledSystemHeaders: {'accept-encoding': true}
  }
  await expect.poll(async () => (await panel.evaluate(storedWorkspace)).draft.editor.protocolSettings).toEqual(expected)
  await extension.restart()
  panel = await extension.openPanel()
  await expectValue(panel, '#follow-redirects', 'false')
  await expectValue(panel, '#keep-method', 'true')
  await expectValue(panel, '#max-redirects', '7')
  await expect(panel.locator('#automatic-headers input[value="accept-encoding"]')).toBeChecked()
  const [saved] = await panel.evaluate(storedHistory)
  expect(saved.editor.protocolSettings).toEqual(expected)

  await click(panel, '#save-request')
  await fill(panel, '#save-request-name', 'With settings')
  await fill(panel, '#new-collection-name', 'Saved API')
  await click(panel, '#confirm-save-as')
  await expectHidden(panel, '#save-as-dialog')
  await click(panel, '#clear-request')
  await expectValue(panel, '#follow-redirects', '')
  await expectValue(panel, '#max-redirects', '')
  await expectHidden(panel, '#settings-count')
  await openCollections(panel)
  await click(panel, '[data-open-collection-request]')
  await expectHidden(panel, '#collections-dialog')
  await expectValue(panel, '#max-redirects', '7')
  await choose(panel, '#follow-redirects', '')
  await openCollections(panel)
  await click(panel, '[data-open-collection-request]')
  await expectVisible(panel, '#collection-unsaved-warning')
  await click(panel, '#discard-collection-changes')
  await expectValue(panel, '#follow-redirects', 'false')
  const {collections} = await panel.evaluate(storedCollections)
  expect(collections[0].requests[0].editor.protocolSettings).toEqual(expected)
}
test('restores the settings from drafts, history, and collections after a restart', persistence)

/** Remove each supported automatic header at the server, on the first host and after a redirect to another host. */
async function automaticHeaders({extension, api}) {
  const panel = await extension.openPanel()
  await panel.locator('#request-method').selectOption('POST')
  await click(panel, '#body-tab')
  await fill(panel, '#request-body', '{"a":1}')
  await fill(panel, '#request-url', redirectUrl(api, `${otherHost(api)}/echo`, 307))
  await send(panel)
  const removable = [
    'accept', 'accept-encoding', 'accept-language', 'content-type', 'user-agent', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest'
  ]
  for (const {headers} of takeRequests(api)) expect(Object.keys(headers)).toEqual(expect.arrayContaining(removable))

  await click(panel, '#protocol-tab')
  const checkboxes = panel.locator('#automatic-headers input')
  await expect(checkboxes).toHaveCount(12)
  for (const checkbox of await checkboxes.all()) await checkbox.check()
  await send(panel)
  const received = takeRequests(api)
  expect(received).toHaveLength(2)
  for (const {headers, body} of received) {
    expect(Object.keys(headers).sort()).toEqual(['cache-control', 'connection', 'content-length', 'host', 'pragma'])
    expect(body).toBe('{"a":1}')
  }
  await click(panel, '#response-request-tab')
  await expect(panel.locator('#response-request-panel')).not.toContainText('user-agent')

  await addEntry(panel, 'headers', 'User-Agent', 'typed/1')
  await addEntry(panel, 'headers', 'Accept', 'text/plain')
  await send(panel)
  for (const {headers} of takeRequests(api)) {
    expect([headers['user-agent'], headers.accept, headers['accept-encoding']]).toEqual(['typed/1', 'text/plain', undefined])
  }
  await click(panel, '#protocol-tab')
  for (const checkbox of await checkboxes.all()) await checkbox.uncheck()
  await expectHidden(panel, '#settings-count')
}
test('removes the selected automatic headers from every request and keeps entered headers', automaticHeaders)

/** Compare the raw request target at the server with the text in the Params tab and the URL field, also after a restart. */
async function queryText({extension, api}) {
  let panel = await extension.openPanel()
  await fill(panel, '#request-url', `${api.origin}/echo`)
  await addEntry(panel, 'params', 'q', '{x}|[1],a:b/@+%26')
  await addEntry(panel, 'params', 's', 'a&b#c 100%')
  const address = `${api.origin}/echo?q={x}|[1],a:b/@+%26&s=a%26b%23c 100%`
  await expectValue(panel, '#request-url', address)
  await send(panel)
  const sent = '/echo?q={x}|[1],a:b/@+%26&s=a%26b%23c%20100%'
  expect(takeRequests(api)[0].url).toBe(sent)
  await savedWorkspaceWith(panel, 'url', address)
  await extension.restart()
  panel = await extension.openPanel()
  await expectValue(panel, '#request-url', address)
  await expect(panel.locator('#params-rows [data-field="value"]').last()).toHaveValue('a&b#c 100%')
  await send(panel)
  expect(takeRequests(api)[0].url).toBe(sent)

  await fill(panel, '#request-url', `${api.origin}/echo?q=%2F+a%zz&s=a b"é'`)
  await click(panel, '#params-tab')
  await expect(panel.locator('#params-rows [data-field="value"]').first()).toHaveValue('%2F+a%zz')
  await click(panel, '#auth-tab')
  await panel.locator('#auth-type').selectOption('api-key')
  await fill(panel, '#api-key-name', 'key')
  await fill(panel, '#api-key-value', 'a+b')
  await panel.locator('#api-key-location').selectOption('query')
  await send(panel)
  expect(takeRequests(api)[0].url).toBe('/echo?q=%2F+a%zz&s=a%20b%22%C3%A9%27&key=a%2Bb')
}
test('sends query text as entered and encodes only separators', queryText)

/** Send a draft from version 1.2.1 with the same query as before, although its rows hold decoded text. */
async function earlierDraft({extension, api}) {
  let panel = await extension.openPanel()
  await fill(panel, '#request-url', `${api.origin}/echo?q=a%2Bb&p=100%25`)
  const {draft} = await savedWorkspaceWith(panel, 'url', `${api.origin}/echo?q=a%2Bb&p=100%25`)
  draft.editor.params = [{enabled: true, key: 'q', value: 'a+b'}, {enabled: true, key: 'p', value: '100%'}]
  await panel.evaluate((workspace) => chrome.storage.local.set({'browsercurl.workspace': workspace}), {draft})
  await extension.restart()
  panel = await extension.openPanel()
  await expect(panel.locator('#params-rows [data-field="value"]').first()).toHaveValue('a%2Bb')
  await addEntry(panel, 'params', 'more', '1')
  await send(panel)
  expect(takeRequests(api)[0].url).toBe('/echo?q=a%2Bb&p=100%25&more=1')
}
test('keeps the query of a draft from an earlier version', earlierDraft)

/** Apply folder and collection settings to a saved request, and let the request override each one. */
async function inheritedSettings({extension, api}) {
  const panel = await extension.openPanel()
  await importCollection(panel, {
    info: {name: 'Parent API', schema},
    protocolProfileBehavior: {followRedirects: false, maxRedirects: 3, disabledSystemHeaders: {accept: true}},
    item: [{
      name: 'Folder', protocolProfileBehavior: {disabledSystemHeaders: {'accept-language': true}},
      item: [{name: 'Child', protocolProfileBehavior: {followRedirects: 'no', maxRedirects: -1}, request: {method: 'GET', url: redirectUrl(api, '/echo').replace('302', '302&q={x}')}}]
    }]
  })
  await expect(panel.locator('#collection-import-warnings li')).toHaveCount(2)
  await click(panel, '[data-open-collection-request]')
  await click(panel, '#protocol-tab')
  await expect(panel.locator('#follow-redirects option').first()).toHaveText('Inherited: Off')
  await expectText(panel, '[data-setting-source="followRedirects"]', 'Set by “Parent API”.')
  await expect(panel.locator('#max-redirects')).toHaveAttribute('placeholder', 'Inherited: 3')
  await expect(panel.locator('#unapplied-settings-list')).toContainText('followRedirects: "no"')
  await expectText(panel, '[data-setting-source="disabledSystemHeaders"]', 'Set by “Folder”.')
  await send(panel)
  const [inherited, ...others] = takeRequests(api)
  expect(others).toEqual([])
  expect(inherited.url).toContain('&q={x}&')
  expect(inherited.headers.accept).toBe('*/*')
  expect(inherited.headers['accept-language']).toBeUndefined()

  await choose(panel, '#follow-redirects', 'true')
  await panel.locator('#automatic-headers input[value="accept"]').check()
  await send(panel)
  const overridden = takeRequests(api)
  expect(overridden).toHaveLength(2)
  expect([overridden[1].headers.accept, overridden[1].headers['accept-language']]).toEqual([undefined, undefined])
  await click(panel, '#inherit-automatic-headers')
  await expect(panel.locator('#automatic-headers input[value="accept"]')).not.toBeChecked()
  await expect(panel.locator('#automatic-headers input[value="accept"]')).toBeFocused()
  const {draft} = await savedWorkspaceWith(panel, 'name', 'Child')
  expect(draft.editor.protocolSettings).toEqual({followRedirects: true, maxRedirects: -1})

  await click(panel, '#clear-request')
  await click(panel, '#show-history')
  await panel.locator('[data-open-history]').last().click()
  await click(panel, '#protocol-tab')
  await expect(panel.locator('#follow-redirects option').first()).toHaveText('Inherited: Off')
  await send(panel)
  expect(takeRequests(api)).toHaveLength(1)
}
test('applies folder and collection settings until the request overrides them', inheritedSettings)
