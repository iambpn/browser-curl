/** Verify the saved cookies in the real extension, against the Cookie header that the local server receives. */
import {readFile} from 'node:fs/promises'
import {test, expect} from './fixtures.mjs'
import {TestHttpServer} from './http-server.mjs'
import {
  addEntry, click, expectText, expectValue, expectVisible, fill, openCollections, rowAction, savedWorkspaceWith, send,
  sessionRules, storedHistory
} from './panel-helpers.mjs'
import {receiveSecretCookie, saveWithExample, secretCookie} from './secret-cookie.mjs'

/** Build an address whose response sets the given cookies. Other query parameters can follow. */
function cookieUrl(origin, path, cookies, query = {}) {
  const url = new URL(path, origin)
  for (const cookie of cookies) url.searchParams.append('set-cookie', cookie)
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
  return url.href
}

/** Return the same server under another host name. The browser resolves every *.localhost name to this computer. */
function withHost(server, host) {
  return server.origin.replace('127.0.0.1', host)
}

/** Send one address through the form and wait for its response. */
async function sendTo(panel, address) {
  await fill(panel, '#request-url', address)
  await send(panel)
}

/** Return the Cookie header of the newest request that the server received for a path. */
function receivedCookie(server, path) {
  const request = server.requests.findLast(({url}) => new URL(url, server.origin).pathname === path)
  if (!request) throw new Error(`The server received no request for ${path}`)
  return request.headers.cookie
}

/** Send one address and return the Cookie header that the server received. */
async function cookieSentTo(panel, server, host = '127.0.0.1') {
  await sendTo(panel, `${withHost(server, host)}/echo`)
  return receivedCookie(server, '/echo')
}

/**
 * Browser callback for page.evaluate(): send GET requests through the real background and return their results.
 * All requests start at the same time, or one after another when isParallel is false.
 * typedCookies holds the Cookie header to type for an origin.
 */
async function sendDirectly({addresses, isParallel, typedCookies = {}}) {
  const authValues = {}
  /** Send one request through its own port, as the sidebar does. */
  function sendOne(url) {
    return new Promise((resolve) => {
      const port = chrome.runtime.connect({name: 'browsercurl.http-request'})
      port.onMessage.addListener(resolve)
      const editor = {name: '', method: 'GET', url, params: [], headers: [], body: '', bodyType: 'json', authType: 'none', authValues}
      const typedCookie = typedCookies[new URL(url).origin]
      const headers = typedCookie ? [['Cookie', typedCookie]] : []
      port.postMessage({
        type: 'send', id: crypto.randomUUID(), editor, request: {method: 'GET', url, headers}, isPrivate: false
      })
    })
  }
  if (isParallel) return Promise.all(addresses.map(sendOne))
  const results = []
  for (const address of addresses) results.push(await sendOne(address))
  return results
}

/** Stop the background worker through the browser's own controls. */
async function stopWorker(extension, panel) {
  const session = await extension.context.newCDPSession(panel)
  const statuses = new Map()
  session.on('ServiceWorker.workerVersionUpdated', ({versions}) => {
    for (const version of versions) statuses.set(version.versionId, version)
  })
  await session.send('ServiceWorker.enable')
  /** Return the running extension worker. */
  function running() { return [...statuses.values()].find(({runningStatus}) => runningStatus === 'running') }
  await expect.poll(() => Boolean(running())).toBe(true)
  const {versionId} = running()
  await session.send('ServiceWorker.stopWorker', {versionId})
  await expect.poll(() => statuses.get(versionId).runningStatus).toBe('stopped')
  await session.detach()
}

/** Return every value of both extension storage areas as text. */
function storedText() {
  return Promise.all([chrome.storage.local.get(null), chrome.storage.session.get(null)])
    .then(([local, session]) => ({local: JSON.stringify(local), session: JSON.stringify(session)}))
}

/** Wait until the server holds the response of a path. */
async function held(server, path) {
  await expect.poll(() => server.held.has(path)).toBe(true)
}

/** Save a cookie from a login, send it with the next request, and join it with a typed Cookie header. */
async function login({extension, api}) {
  const panel = await extension.openPanel()
  await sendTo(panel, cookieUrl(api.origin, '/echo', ['sid=first; HttpOnly; Path=/', 'theme=dark; Path=/']))
  expect(receivedCookie(api, '/echo')).toBeUndefined()
  expect(await cookieSentTo(panel, api)).toBe('sid=first; theme=dark')
  await click(panel, '#response-request-tab')
  await expect(panel.locator('#response-request-panel')).toContainText('cookie: sid=first; theme=dark')
  await addEntry(panel, 'headers', 'Cookie', 'sid=typed; x=1')
  expect(await cookieSentTo(panel, api)).toBe('sid=typed; x=1; theme=dark')
}
test('sends the cookies of a login with the next request', login)

/** Send a cookie that a redirect set to the next step, and label it in the response and in history. */
async function redirectLogin({extension, api}) {
  let panel = await extension.openPanel()
  const next = cookieUrl(api.origin, '/echo', ['last=2; Path=/'])
  await sendTo(panel, cookieUrl(api.origin, '/redirect-to', ['sid=redirect; Path=/; HttpOnly', 'step=1; Path=/'], {to: next}))
  expect(receivedCookie(api, '/redirect-to')).toBeUndefined()
  expect(receivedCookie(api, '/echo')).toBe('sid=redirect; step=1')
  /** Check the Headers tab of the displayed response. */
  async function expectCookieHeaders() {
    await click(panel, '#response-headers-tab')
    const headers = await panel.locator('#response-headers-panel').textContent()
    const [response, redirect] = headers.split('\n\n')
    expect(response).toContain('set-cookie: last=2; Path=/')
    expect(response).not.toContain('sid=redirect')
    expect(redirect).toContain(`Redirect 1 (302 from ${api.origin}/redirect-to?`)
    expect(redirect).toContain('set-cookie: sid=redirect; Path=/; HttpOnly\nset-cookie: step=1; Path=/')
  }
  await expectCookieHeaders()
  await panel.close()
  panel = await extension.openPanel()
  await click(panel, '#clear-request')
  await click(panel, '#show-history')
  await click(panel, '[data-open-history]')
  await expectCookieHeaders()
}
test('saves and shows the cookies of a redirect', redirectLogin)

/** Keep the cookies of the browser and the cookies of the extension apart, in both directions. */
async function browserIsolation({extension, api}) {
  const tab = await extension.context.newPage()
  const cookies = ['lax=browser; SameSite=Lax; Path=/', 'strict=browser; SameSite=Strict; Path=/', 'sid=browser; HttpOnly; Path=/']
  await tab.goto(cookieUrl(api.origin, '/echo', cookies))
  await tab.goto(`${api.origin}/echo?tab=1`)
  expect(receivedCookie(api, '/echo')).toBe('lax=browser; strict=browser; sid=browser')

  const panel = await extension.openPanel()
  expect(await cookieSentTo(panel, api)).toBeUndefined()
  await sendTo(panel, cookieUrl(api.origin, '/redirect-to', ['sid=panel; Path=/', 'lax=gone; Max-Age=0; Path=/'], {to: '/echo'}))
  expect(receivedCookie(api, '/echo')).toBe('sid=panel')

  await tab.reload()
  expect(receivedCookie(api, '/echo')).toBe('lax=browser; strict=browser; sid=browser')
  expect(await cookieSentTo(panel, api)).toBe('sid=panel')
  const stored = await extension.context.cookies(api.origin)
  expect(stored.map(({name, value}) => `${name}=${value}`).sort()).toEqual(['lax=browser', 'sid=browser', 'strict=browser'])
}
test('never sends or changes the cookies of the browser', browserIsolation)

/** Leave the saved cookies alone when the Settings tab turns them off, but show the received values. */
async function cookiesOff({extension, api}) {
  const panel = await extension.openPanel()
  await sendTo(panel, cookieUrl(api.origin, '/echo', ['sid=saved; Path=/']))
  await click(panel, '#protocol-tab')
  await panel.locator('#use-cookies').selectOption('true')
  await addEntry(panel, 'headers', 'Cookie', 'typed=1')
  const target = cookieUrl(api.origin, '/echo', ['sid=ignored; Path=/', 'new=ignored; Path=/'])
  await sendTo(panel, cookieUrl(api.origin, '/redirect-to', ['step=ignored; Path=/'], {to: target}))
  expect(receivedCookie(api, '/redirect-to')).toBe('typed=1')
  expect(receivedCookie(api, '/echo')).toBe('typed=1')
  await click(panel, '#response-headers-tab')
  for (const value of ['sid=ignored', 'new=ignored', 'step=ignored']) {
    await expect(panel.locator('#response-headers-panel')).toContainText(`set-cookie: ${value}`)
  }
  await click(panel, '#clear-request')
  expect(await cookieSentTo(panel, api)).toBe('sid=saved')
}
test('sends and saves no cookies when the request turns them off', cookiesOff)

/** Send no credentials of the first host to another host, and find the cookies of each host again. */
async function otherHosts({extension, api}) {
  const other = new TestHttpServer()
  await other.start()
  try {
    const panel = await extension.openPanel()
    const target = withHost(other, 'localhost')
    await sendTo(panel, cookieUrl(target, '/echo', ['theirs=1; Path=/']))
    await click(panel, '#auth-tab')
    await panel.locator('#auth-type').selectOption('bearer')
    await fill(panel, '#bearer-token', 'secret-token')
    await addEntry(panel, 'headers', 'Cookie', 'typed=1')
    await sendTo(panel, cookieUrl(api.origin, '/redirect-to', ['ours=1; Path=/'], {to: `${target}/echo`}))
    expect(receivedCookie(api, '/redirect-to')).toBe('typed=1')
    expect(receivedCookie(other, '/echo')).toBe('theirs=1')
    expect(other.requests.at(-1).headers.authorization).toBeUndefined()
    await expectText(panel, '#response-note', `Typed Cookie and Authorization were not sent to ${target}, because the redirect changed the host, port, or protocol.`)
  } finally {
    await other.close()
  }
}
test('sends no credentials of the first host after a redirect to another host', otherHosts)

/**
 * Send to a host, a subdomain, another host, and another port many times at once.
 * Each request must carry only its own cookies. Ports share saved cookies, so the other port gets a typed value.
 */
async function parallelRequests({extension, api}) {
  const other = new TestHttpServer()
  await other.start()
  try {
    await checkParallelRequests(await extension.openPanel(), api, other)
  } finally {
    await other.close()
  }
}
test('sends only the cookies of its own host and port with parallel requests', parallelRequests)

/** Send 300 requests to five addresses at once, and check the cookies that both servers received. */
async function checkParallelRequests(panel, api, other) {
  const hosts = ['localhost', 'api.localhost', 'www.localhost', '127.0.0.1']
  const logins = hosts.map((host) => cookieUrl(withHost(api, host), '/echo', [`sid=${host}; Path=/`]))
  await panel.evaluate(sendDirectly, {addresses: logins, isParallel: false})
  api.requests.length = 0
  const addresses = []
  for (let round = 0; round < 60; round += 1) {
    for (const host of hosts) addresses.push(`${withHost(api, host)}/echo?round=${round}`)
    addresses.push(`${other.origin}/echo?round=${round}`)
  }
  const results = await panel.evaluate(sendDirectly, {
    addresses, isParallel: true, typedCookies: {[other.origin]: 'sid=other-port'}
  })
  expect(results.filter(({type}) => type !== 'response')).toEqual([])
  expect(api.requests).toHaveLength(60 * hosts.length)
  const wrong = api.requests.filter(({headers}) => headers.cookie !== `sid=${headers.host.split(':')[0]}`)
  expect(wrong).toEqual([])
  expect(other.requests.map(({headers}) => headers.cookie)).toEqual(Array(60).fill('sid=other-port'))
}

/** Lose no cookie of many logins, because the browser can report the headers after the response. */
async function manyLogins({extension, api}) {
  const panel = await extension.openPanel()
  const addresses = []
  for (let index = 0; index < 100; index += 1) {
    addresses.push(cookieUrl(api.origin, '/echo', [`sid=${index}; Path=/`]))
  }
  const results = await panel.evaluate(sendDirectly, {addresses, isParallel: false})
  expect(results.filter(({response}) => response?.status !== 200 || response.cookieProblem)).toEqual([])
  const received = api.requests.map(({headers}) => headers.cookie)
  expect(received).toEqual([undefined, ...Array.from({length: 99}, (_, index) => `sid=${index}`)])
}
test('loses no cookie of one hundred logins', manyLogins)

/** Keep cookies after the worker stops. After a browser restart, keep only cookies with an expiry date. */
async function lifetimes({extension, api}) {
  let panel = await extension.openPanel()
  await sendTo(panel, cookieUrl(api.origin, '/echo', ['session=1; Path=/', 'kept=2; Path=/; Max-Age=3600']))
  await stopWorker(extension, panel)
  expect((await cookieSentTo(panel, api)).split('; ').sort()).toEqual(['kept=2', 'session=1'])
  await panel.close()
  panel = await extension.openPanel()
  expect((await cookieSentTo(panel, api)).split('; ').sort()).toEqual(['kept=2', 'session=1'])
  expect((await panel.evaluate(storedText)).local).not.toMatch(/"key":"session"/)
  await extension.restart()
  panel = await extension.openPanel()
  expect(await cookieSentTo(panel, api)).toBe('kept=2')
}
test('keeps cookies after the worker stops, and deletes session cookies when the browser closes', lifetimes)

/** View cookies, delete one, and delete all. The cookies of the browser stay unchanged. */
async function cookieScreen({extension, api}) {
  const tab = await extension.context.newPage()
  await tab.goto(cookieUrl(api.origin, '/echo', ['sid=browser; Path=/']))
  const panel = await extension.openPanel()
  await click(panel, '#show-cookies')
  await expectVisible(panel, '#cookies-empty')
  await expect(panel.locator('#clear-cookies')).toBeDisabled()
  await click(panel, '#close-cookies')
  await sendTo(panel, cookieUrl(api.origin, '/echo', [
    'sid=one; Path=/; HttpOnly', 'theme=<b>dark</b>; Path=/; Max-Age=3600', 'empty=; Path=/'
  ]))
  await click(panel, '#show-cookies')
  const items = panel.locator('#cookies-list li')
  await expect(items).toHaveCount(3)
  await expect(items.nth(1)).toContainText('sid')
  await expect(items.nth(1)).toContainText('127.0.0.1 · / · Until the browser closes · HttpOnly')
  await expect(items.nth(2).locator('code')).toHaveText('<b>dark</b>')
  await panel.getByRole('button', {name: 'Delete cookie sid for 127.0.0.1/', exact: true}).click()
  await expect(items).toHaveCount(2)
  await click(panel, '#close-cookies')
  expect((await cookieSentTo(panel, api)).split('; ').sort()).toEqual(['empty=', 'theme=<b>dark</b>'])
  await click(panel, '#show-cookies')
  await click(panel, '#clear-cookies')
  await expect(items).toHaveCount(0)
  await expectVisible(panel, '#cookies-empty')
  await click(panel, '#close-cookies')
  expect(await cookieSentTo(panel, api)).toBeUndefined()
  await tab.reload()
  expect(receivedCookie(api, '/echo')).toBe('sid=browser')
}
test('shows the saved cookies, deletes one, and deletes all', cookieScreen)

/** Export a collection with a saved request and a saved response. The file must not contain the received cookie. */
async function exportWithoutCookies({extension, api}) {
  const panel = await extension.openPanel()
  await receiveSecretCookie(panel, api)
  await saveWithExample(panel)
  await openCollections(panel)
  await rowAction(panel.locator('.collection-row').first(), 'Export')
  const ready = panel.waitForEvent('download')
  await click(panel, '#confirm-collection-export')
  const download = await ready
  const file = await readFile(await download.path(), 'utf8')
  const [item] = JSON.parse(file).item
  expect(item.response[0].header.map(({key}) => key)).toContain('x-shown')
  expect(file).not.toContain(secretCookie)
}
test('exports no received cookies', exportWithoutCookies)

/** Cancel during a later step of a redirect. The first step's cookie stays, and no header rule remains. */
async function cancelAfterRedirect({extension, api}) {
  const panel = await extension.openPanel()
  await fill(panel, '#request-url', cookieUrl(api.origin, '/redirect-to', ['sid=1; Path=/'], {to: '/hold/later'}))
  await click(panel, '#send-request')
  await held(api, '/hold/later')
  expect(receivedCookie(api, '/hold/later')).toBe('sid=1')
  await click(panel, '#send-request')
  await expect(panel.locator('#request-error')).toHaveText('Request canceled.')
  await expect.poll(() => panel.evaluate(sessionRules)).toEqual([])
  expect(await cookieSentTo(panel, api)).toBe('sid=1')
}
test('cancels a request during a later redirect step', cancelAfterRedirect)

/** Use one time limit for the whole chain with the real clock. */
async function timeoutAfterRedirect({extension, api}) {
  const panel = await extension.openPanel()
  await fill(panel, '#request-url', cookieUrl(api.origin, '/redirect-to', ['sid=1; Path=/'], {to: '/hold/timeout'}))
  await click(panel, '#send-request')
  await expect(panel.locator('#request-error')).toContainText('timed out after 30 seconds', {timeout: 40000})
  await expect.poll(() => panel.evaluate(sessionRules)).toEqual([])
}
test('times out during a later redirect step', timeoutAfterRedirect)

/** Show the real status and headers of a redirect that has no target. */
async function redirectWithoutLocation({extension, api}) {
  const panel = await extension.openPanel()
  await sendTo(panel, cookieUrl(api.origin, '/redirect-without-location', ['sid=1; Path=/']))
  await expectText(panel, '#response-status', '302 Found')
  await expect(panel.locator('#response-content')).toHaveText('(body not available: the browser does not provide the body of a redirect)')
  await expect(panel.locator('#response-note')).toHaveText('The server sent a redirect status without a Location header, so there is no address to follow.')
  expect(await cookieSentTo(panel, api)).toBe('sid=1')
}
test('shows the status of a redirect without a Location header', redirectWithoutLocation)

/** Return the history addresses that a panel in a tab or a side panel shows. */
async function historyUrls(panel) {
  await panel.click('#show-history')
  /** Read the list, or the text that replaces an empty list. */
  function shown() {
    return panel.evaluate(() => {
      const isEmpty = document.querySelector('#history-empty').checkVisibility()
      const urls = Array.from(document.querySelectorAll('[data-history-url]'), (node) => node.textContent)
      return isEmpty || urls.length ? urls : undefined
    })
  }
  await expect.poll(shown).toBeDefined()
  const urls = await shown()
  await panel.click('#close-history')
  return urls
}

/** Send from a side panel and return the Cookie header that the server received. */
async function sidePanelCookie(panel, server) {
  await panel.send(`${server.origin}/echo`)
  return receivedCookie(server, '/echo')
}

/** Keep the cookies of private windows apart, and delete them with the last private window. */
async function privateCookies({extension, api}) {
  await extension.allowPrivateWindows()
  const normal = await extension.openPanel()
  await sendTo(normal, cookieUrl(api.origin, '/echo', ['sid=normal; Path=/']))
  const firstWindow = await extension.openPrivateWindow()
  const secondWindow = await extension.openPrivateWindow()
  const first = await extension.openSidePanel(firstWindow)
  expect(await sidePanelCookie(first, api)).toBeUndefined()
  await first.send(cookieUrl(api.origin, '/echo', ['sid=private-secret; Path=/; Max-Age=3600']))
  expect(await sidePanelCookie(first, api)).toBe('sid=private-secret')
  await first.click('#show-cookies')
  await expect.poll(() => first.texts('#cookies-list code')).toEqual(['private-secret'])
  expect(await first.texts('#cookies-description')).toEqual([expect.stringContaining('private windows')])
  expect(await cookieSentTo(normal, api)).toBe('sid=normal')
  expect((await normal.evaluate(storedText)).local).not.toContain('private-secret')

  await extension.closeWindow(firstWindow)
  const second = await extension.openSidePanel(secondWindow)
  expect(await sidePanelCookie(second, api)).toBe('sid=private-secret')
  await extension.closeWindow(secondWindow)
  await expect.poll(async () => (await normal.evaluate(storedText)).session).not.toContain('private-secret')
  const nextWindow = await extension.openPrivateWindow()
  const next = await extension.openSidePanel(nextWindow)
  expect(await sidePanelCookie(next, api)).toBeUndefined()
  expect(await cookieSentTo(normal, api)).toBe('sid=normal')
}
test('keeps private cookies apart and deletes them with the last private window', privateCookies)

/** Browser callback: report a private window, but only after the test calls window.reportWindow(). */
function delayWindowType() {
  chrome.windows.getCurrent = (finish) => {
    window.reportWindow = () => finish({incognito: true})
  }
}

/** Browser callback: try to send a request with the keyboard shortcut. */
function pressSendShortcut(address) {
  document.querySelector('#request-url').value = address
  document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', ctrlKey: true}))
}

/** Send nothing while the panel does not know if its window is private. Then send only private cookies. */
async function unknownWindowType({extension, api}) {
  const normal = await extension.openPanel()
  await sendTo(normal, cookieUrl(api.origin, '/echo', ['sid=normal; Path=/']))
  const panel = await extension.context.newPage()
  await panel.addInitScript(delayWindowType)
  await panel.goto(normal.url())
  await panel.waitForFunction(() => window.reportWindow)
  await panel.evaluate(pressSendShortcut, `${api.origin}/early`)
  await panel.evaluate(() => window.reportWindow())
  await expect(panel.locator('#history-description')).toContainText('private window')
  expect(await cookieSentTo(panel, api)).toBeUndefined()
  expect(api.requests.map(({url}) => new URL(url, api.origin).pathname)).toEqual(['/echo', '/echo'])
  expect(await normal.evaluate(storedHistory)).toHaveLength(1)
}
test('sends nothing before the panel knows if its window is private', unknownWindowType)

/** Keep the history and the draft of a private window only while its panel is open. */
async function privateHistory({extension, api}) {
  await extension.allowPrivateWindows()
  const normal = await extension.openPanel()
  await sendTo(normal, `${api.origin}/echo?normal=1`)
  await fill(normal, '#request-url', 'https://normal.test/draft')
  await savedWorkspaceWith(normal, 'url', 'https://normal.test/draft')
  const windowId = await extension.openPrivateWindow()
  let panel = await extension.openSidePanel(windowId)
  expect(await panel.value('#request-url')).toBe('')
  expect(await historyUrls(panel)).toEqual([])
  const secretUrl = `${api.origin}/echo?token=history-secret`
  await panel.send(secretUrl)
  expect(await historyUrls(panel)).toEqual([secretUrl])
  expect(await historyUrls(normal)).toEqual([`${api.origin}/echo?normal=1`])

  await panel.click('#clear-request')
  await panel.click('#show-history')
  await expect.poll(() => panel.texts('[data-open-history]')).toHaveLength(1)
  await panel.click('[data-open-history]')
  await expect.poll(() => panel.texts('#response-status')).toEqual(['200 OK'])
  expect(await panel.value('#request-url')).toBe(secretUrl)
  await panel.click('#back-to-draft')
  expect(await panel.value('#request-url')).toBe('')

  await panel.fill('#request-url', 'https://private.test/?token=draft-secret')
  await new Promise((resolve) => setTimeout(resolve, 500))
  await panel.close()
  panel = await extension.openSidePanel(windowId)
  expect(await panel.value('#request-url')).toBe('')
  expect(await historyUrls(panel)).toEqual([])
  await panel.fill('#request-url', 'https://private.test/?token=late-secret')
  await panel.close()
  panel = await extension.openSidePanel(windowId)
  expect(await panel.value('#request-url')).toBe('')

  const reopened = await extension.openPanel()
  await expectValue(reopened, '#request-url', 'https://normal.test/draft')
  expect(await historyUrls(reopened)).toEqual([`${api.origin}/echo?normal=1`])
  const stored = await reopened.evaluate(storedText)
  expect(stored.local + stored.session).not.toMatch(/history-secret|draft-secret|late-secret/)
}
test('deletes the history and the draft of a private window when its panel closes', privateHistory)

/** Do not save a private request that ends after its panel closed. */
async function privateRunningRequest({extension, api}) {
  await extension.allowPrivateWindows()
  const windowId = await extension.openPrivateWindow()
  let panel = await extension.openSidePanel(windowId)
  await panel.fill('#request-url', `${api.origin}/hold/private`)
  await panel.click('#send-request')
  await held(api, '/hold/private')
  await panel.close()
  api.release('/hold/private', '{"late":"late-response"}')
  const normal = await extension.openPanel()
  await sendTo(normal, `${api.origin}/echo?normal=1`)
  panel = await extension.openSidePanel(windowId)
  expect(await historyUrls(panel)).toEqual([])
  const history = await normal.evaluate(storedHistory)
  expect(history.map(({request}) => request.url)).toEqual([`${api.origin}/echo?normal=1`])
  const stored = await normal.evaluate(storedText)
  expect(stored.local + stored.session).not.toMatch(/late-response|hold\/private/)
}
test('does not save a private request that ends after its panel closed', privateRunningRequest)
