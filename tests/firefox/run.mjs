/**
 * Check the saved cookies in a real, headless Firefox with a new profile, against a local server.
 * Set FIREFOX_BINARY to the path of Firefox. The default is the firefox command.
 */
import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {TestHttpServer} from '../../e2e/http-server.mjs'
import {Firefox} from './marionette.mjs'

const extensionFolder = fileURLToPath(new URL('../../dist/firefox', import.meta.url))
const extensionUuid = '11111111-2222-4333-8444-555555555555'
const panelUrl = `moz-extension://${extensionUuid}/sidebar/index.html`

/** Build an address whose response sets the given cookies. Other query parameters can follow. */
function cookieUrl(origin, path, cookies, query = {}) {
  const url = new URL(path, origin)
  for (const cookie of cookies) url.searchParams.append('set-cookie', cookie)
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
  return url.href
}

/** Return the same server under another host name. Firefox resolves every *.localhost name to this computer. */
function withHost(server, host) {
  return server.origin.replace('127.0.0.1', host)
}

/** Return the Cookie header of the newest request that the server received for a path. */
function receivedCookie(server, path) {
  const request = server.requests.findLast(({url}) => new URL(url, server.origin).pathname === path)
  assert.ok(request, `The server received no request for ${path}`)
  return request.headers.cookie
}

/** Return the cookies of a Cookie header in alphabetical order. */
function sortedCookies(header) {
  return header?.split('; ').sort()
}

/** Page callback: put text in a field as a user does. */
function fillField({selector, value}) {
  const field = document.querySelector(selector)
  field.value = value
  field.dispatchEvent(new Event('input', {bubbles: true}))
  field.dispatchEvent(new Event('change', {bubbles: true}))
}

/** Page callback: click one visible, enabled control. */
function clickControl(selector) {
  const control = document.querySelector(selector)
  if (!control?.checkVisibility() || control.disabled) throw new Error(`Cannot click ${selector}`)
  control.click()
}

/** Page callback: wait up to 40 seconds for a selector to match a visible element, and return its text. */
async function visibleText(selector) {
  const end = Date.now() + 40000
  while (Date.now() < end) {
    const element = document.querySelector(selector)
    if (element?.checkVisibility()) return element.textContent
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Not visible: ${selector}`)
}

/** Page callback: wait until the panel shows a finished request, and return its error text. */
async function finishedRequest() {
  const button = document.querySelector('#send-request')
  await new Promise((resolve) => setTimeout(resolve, 0))
  while (button.textContent.trim() !== 'Send') await new Promise((resolve) => setTimeout(resolve, 10))
  const error = document.querySelector('#request-error')
  return error.checkVisibility() ? error.textContent : ''
}

/**
 * Page callback: send GET requests through the background, together or one after another.
 * typedCookies holds the Cookie header to type for an origin.
 */
async function sendDirectly({addresses, isParallel, typedCookies = {}}) {
  const authValues = {}
  /** Send one request through its own port, as the sidebar does. */
  function sendOne(url) {
    return new Promise((resolve) => {
      const port = browser.runtime.connect({name: 'browsercurl.http-request'})
      port.onMessage.addListener(resolve)
      const editor = {name: '', method: 'GET', url, params: [], headers: [], body: '', bodyType: 'json', authType: 'none', authValues}
      const typedCookie = typedCookies[new URL(url).origin]
      const headers = typedCookie ? [['Cookie', typedCookie]] : []
      const request = {method: 'GET', url, headers}
      port.postMessage({type: 'send', id: crypto.randomUUID(), editor, request, isPrivate: false})
    })
  }
  if (isParallel) return Promise.all(addresses.map(sendOne))
  const results = []
  for (const address of addresses) results.push(await sendOne(address))
  return results
}

/** Page callback: return both extension storage areas as text. */
async function storedText() {
  const local = await browser.storage.local.get(null)
  const session = await browser.storage.session.get(null)
  return {local: JSON.stringify(local), session: JSON.stringify(session)}
}

/** Page callback: return the text of every element that matches a selector. */
function allTexts(selector) {
  return Array.from(document.querySelectorAll(selector), (element) => element.textContent)
}

/** Browser window callback: open an address in the front tab. */
function openAddress(url) {
  const triggeringPrincipal = Services.scriptSecurityManager.getSystemPrincipal()
  window.gBrowser.selectedBrowser.fixupAndLoadURIString(url, {triggeringPrincipal})
}

/** Page callback: mark this page, so a later page in the same window is recognizable. */
function markOldPage() {
  window.isOldPage = true
}

/** Page callback: return true when this is a new panel that accepts input. */
function isNewPanel(url) {
  const isLoaded = location.href === url && document.readyState === 'complete'
  return isLoaded && !window.isOldPage && !document.querySelector('#root').inert
}

/** One browser window that shows the panel or a web page. */
class Page {
  /** Use the window with the given handle in a running Firefox. */
  constructor(firefox, handle) {
    this.firefox = firefox
    this.handle = handle
  }

  /** Run a page callback in this window. */
  async evaluate(callback, argument) {
    await this.firefox.send('WebDriver:SwitchToWindow', {handle: this.handle})
    return this.firefox.evaluate(callback, argument)
  }

  /** Open a web address. */
  async visit(url) {
    await this.firefox.send('WebDriver:SwitchToWindow', {handle: this.handle})
    await this.firefox.send('WebDriver:Navigate', {url})
  }

  /** Open the extension panel as a page, and wait until it is ready. */
  async showPanel() {
    await this.evaluate(markOldPage)
    await this.firefox.send('Marionette:SetContext', {value: 'chrome'})
    await this.firefox.evaluate(openAddress, panelUrl)
    await this.firefox.send('Marionette:SetContext', {value: 'content'})
    await this.waitForPanel()
  }

  /** Wait up to 20 seconds for a new panel. A page that closes during a check counts as not ready. */
  async waitForPanel() {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const isReady = await this.evaluate(isNewPanel, panelUrl).catch(() => false)
      if (isReady) return
      await delay(100)
    }
    throw new Error('The panel did not open.')
  }

  /** Fill one field. */
  fill(selector, value) {
    return this.evaluate(fillField, {selector, value})
  }

  /** Click one control. */
  click(selector) {
    return this.evaluate(clickControl, selector)
  }

  /** Send one address through the form, wait for the end, and require a response. */
  async send(url) {
    await this.fill('#request-url', url)
    await this.click('#send-request')
    assert.equal(await this.evaluate(finishedRequest), '')
  }

  /** Send one address and return the Cookie header that the server received. */
  async cookieSentTo(server) {
    await this.send(`${server.origin}/echo`)
    return receivedCookie(server, '/echo')
  }

  /** Add one request header through the form. */
  async addHeader(key, value) {
    await this.click('#headers-tab')
    await this.click('[data-add="headers"]')
    await this.fill('#headers-rows .entry-row:last-child [data-field="key"]', key)
    await this.fill('#headers-rows .entry-row:last-child [data-field="value"]', value)
  }

  /** Return the text of the response's Headers tab. */
  async responseHeaders() {
    await this.click('#response-headers-tab')
    return this.evaluate(visibleText, '#response-headers-panel')
  }

  /** Return the addresses in the history window. */
  async history() {
    await this.click('#show-history')
    await delay(300)
    const urls = await this.evaluate(allTexts, '[data-history-url]')
    await this.click('#close-history')
    return urls
  }

  /** Close this window, and continue in one that stays open. */
  async close() {
    await this.firefox.send('WebDriver:SwitchToWindow', {handle: this.handle})
    const [handle] = await this.firefox.send('WebDriver:CloseWindow')
    await this.firefox.send('WebDriver:SwitchToWindow', {handle})
  }
}

/** Start Firefox with the profile, and install the built extension until Firefox closes. */
async function startFirefox(profile) {
  const manifest = JSON.parse(await readFile(join(extensionFolder, 'manifest.json'), 'utf8'))
  const uuids = JSON.stringify({[manifest.browser_specific_settings.gecko.id]: extensionUuid})
  const firefox = new Firefox()
  try {
    const version = await firefox.start(process.env.FIREFOX_BINARY || 'firefox', profile, {
      'extensions.webextensions.uuids': uuids,
      'extensions.webextensions.keepStorageOnUninstall': true,
      'extensions.webextensions.keepUuidOnUninstall': true
    })
    await firefox.send('Addon:Install', {path: extensionFolder, temporary: true, allowPrivateBrowsing: true})
    return {firefox, version}
  } catch (error) {
    await firefox.stop()
    throw error
  }
}

/** Open a new window. */
async function openWindow(firefox, isPrivate) {
  const {handle} = await firefox.send('WebDriver:NewWindow', {type: 'window', private: isPrivate})
  return new Page(firefox, handle)
}

/** Open a new window with the panel. */
async function openPanel(firefox, isPrivate = false) {
  const page = await openWindow(firefox, isPrivate)
  await page.showPanel()
  return page
}

/** Delete every saved cookie through the cookie window. */
async function clearCookies(panel) {
  await panel.click('#show-cookies')
  await delay(200)
  const names = await panel.evaluate(allTexts, '#cookies-list .cookie-name')
  if (names.length) await panel.click('#clear-cookies')
  await panel.evaluate(visibleText, '#cookies-empty')
  await panel.click('#close-cookies')
}

/** Save the cookies of a login, send them, and join them with a typed Cookie header. */
async function login({panel, api}) {
  await panel.send(cookieUrl(api.origin, '/echo', ['sid=first; HttpOnly; Path=/', 'theme=dark; Path=/']))
  assert.equal(receivedCookie(api, '/echo'), undefined)
  assert.deepEqual(sortedCookies(await panel.cookieSentTo(api)), ['sid=first', 'theme=dark'])
  await panel.addHeader('Cookie', 'sid=typed; x=1')
  assert.deepEqual(sortedCookies(await panel.cookieSentTo(api)), ['sid=typed', 'theme=dark', 'x=1'])
}

/** Send the cookies of a redirect with the next step, and show them in the response and in history. */
async function redirectLogin({panel, api}) {
  const next = cookieUrl(api.origin, '/echo', ['last=2; Path=/'])
  await panel.send(cookieUrl(api.origin, '/redirect-to', ['sid=redirect; Path=/; HttpOnly', 'step=1; Path=/'], {to: next}))
  assert.deepEqual(sortedCookies(receivedCookie(api, '/echo')), ['sid=redirect', 'step=1'])
  /** Check the Set-Cookie values and the label of the redirect step. */
  async function checkHeaders() {
    const [response, redirect] = (await panel.responseHeaders()).split('\n\n')
    assert.match(response, /set-cookie: last=2; Path=\//)
    assert.ok(redirect.includes(`Redirect 1 (302 from ${api.origin}/redirect-to?`), redirect)
    assert.match(redirect, /set-cookie: sid=redirect; Path=\/; HttpOnly\nset-cookie: step=1; Path=\//)
  }
  await checkHeaders()
  await panel.showPanel()
  await panel.click('#clear-request')
  await panel.click('#show-history')
  await panel.evaluate(visibleText, '[data-open-history]')
  await panel.click('[data-open-history]')
  await panel.evaluate(visibleText, '#response-stats')
  await checkHeaders()
}

/** Keep the cookies of the browser and the saved cookies apart, in both directions. */
async function browserIsolation({firefox, panel, api}) {
  const tab = await openWindow(firefox, false)
  const cookies = ['lax=browser; SameSite=Lax; Path=/', 'strict=browser; SameSite=Strict; Path=/', 'sid=browser; HttpOnly; Path=/']
  const expected = ['lax=browser', 'sid=browser', 'strict=browser']
  await tab.visit(cookieUrl(api.origin, '/echo', cookies))
  await tab.visit(`${api.origin}/echo?tab=1`)
  assert.deepEqual(sortedCookies(receivedCookie(api, '/echo')), expected)
  assert.equal(await panel.cookieSentTo(api), undefined)
  await panel.send(cookieUrl(api.origin, '/redirect-to', ['sid=panel; Path=/', 'lax=gone; Max-Age=0; Path=/'], {to: '/echo'}))
  assert.equal(receivedCookie(api, '/echo'), 'sid=panel')
  await tab.visit(`${api.origin}/echo?tab=2`)
  assert.deepEqual(sortedCookies(receivedCookie(api, '/echo')), expected)
  await clearCookies(panel)
  await tab.visit(`${api.origin}/echo?tab=3`)
  assert.deepEqual(sortedCookies(receivedCookie(api, '/echo')), expected)
  await tab.close()
}

/** Leave the saved cookies alone when the request turns them off, but show the received values. */
async function cookiesOff({panel, api}) {
  await panel.send(cookieUrl(api.origin, '/echo', ['sid=saved; Path=/']))
  await panel.click('#protocol-tab')
  await panel.fill('#use-cookies', 'true')
  const target = cookieUrl(api.origin, '/echo', ['sid=ignored; Path=/'])
  await panel.send(cookieUrl(api.origin, '/redirect-to', ['step=ignored; Path=/'], {to: target}))
  assert.equal(receivedCookie(api, '/redirect-to'), undefined)
  assert.equal(receivedCookie(api, '/echo'), undefined)
  const headers = await panel.responseHeaders()
  assert.match(headers, /set-cookie: sid=ignored/)
  assert.match(headers, /set-cookie: step=ignored/)
  await panel.click('#clear-request')
  assert.equal(await panel.cookieSentTo(api), 'sid=saved')
}

/** Send no cookie of the first host to another host. */
async function otherHost({panel, api}) {
  const target = withHost(api, 'localhost')
  await panel.send(cookieUrl(target, '/echo', ['theirs=1; Path=/']))
  await panel.addHeader('Cookie', 'typed=1')
  await panel.send(cookieUrl(api.origin, '/redirect-to', ['ours=1; Path=/'], {to: `${target}/echo`}))
  assert.equal(receivedCookie(api, '/redirect-to'), 'typed=1')
  assert.equal(receivedCookie(api, '/echo'), 'theirs=1')
}

/**
 * Send to four hosts and another port many times at once. Each request must carry only its own cookie.
 * Ports share saved cookies, so the other port gets a typed value.
 */
async function parallelRequests({panel, api}) {
  const other = new TestHttpServer()
  await other.start()
  try {
    await checkParallelRequests(panel, api, other)
  } finally {
    await other.close()
  }
}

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
  assert.deepEqual(results.filter(({type}) => type !== 'response'), [])
  assert.equal(api.requests.length, 60 * hosts.length)
  const wrong = api.requests.filter(({headers}) => headers.cookie !== `sid=${headers.host.split(':')[0]}`)
  assert.deepEqual(wrong, [])
  assert.deepEqual(other.requests.map(({headers}) => headers.cookie), Array(60).fill('sid=other-port'))
}

/** Lose no cookie of one hundred logins. */
async function manyLogins({panel, api}) {
  const addresses = []
  for (let index = 0; index < 100; index += 1) addresses.push(cookieUrl(api.origin, '/echo', [`sid=${index}; Path=/`]))
  const results = await panel.evaluate(sendDirectly, {addresses, isParallel: false})
  assert.deepEqual(results.filter(({response}) => response?.status !== 200 || response.cookieProblem), [])
  const received = api.requests.map(({headers}) => headers.cookie)
  assert.deepEqual(received, [undefined, ...Array.from({length: 99}, (_, index) => `sid=${index}`)])
}

/** Keep private cookies, history, and drafts out of normal windows, and delete them with the last private window. */
async function privateWindows({firefox, panel, api}) {
  await panel.send(cookieUrl(api.origin, '/echo', ['sid=normal; Path=/']))
  const tab = await openWindow(firefox, true)
  await tab.visit(cookieUrl(api.origin, '/echo', ['sid=private-tab; Path=/']))
  let hidden = await openPanel(firefox, true)
  assert.equal(await hidden.cookieSentTo(api), undefined)
  await hidden.send(cookieUrl(api.origin, '/echo', ['sid=private-secret; Path=/; Max-Age=3600'], {token: 'history-secret'}))
  assert.equal(await hidden.cookieSentTo(api), 'sid=private-secret')
  assert.equal((await hidden.history()).length, 3)
  await hidden.fill('#request-url', 'https://private.test/?token=draft-secret')
  await delay(500)
  assert.equal(await panel.cookieSentTo(api), 'sid=normal')
  const during = await panel.evaluate(storedText)
  assert.doesNotMatch(during.local, /private-secret|history-secret|draft-secret/)
  assert.doesNotMatch(during.session, /history-secret|draft-secret/)
  await hidden.close()
  hidden = await openPanel(firefox, true)
  assert.deepEqual(await hidden.history(), [])
  assert.equal(await hidden.evaluate(() => document.querySelector('#request-url').value), '')
  assert.equal(await hidden.cookieSentTo(api), 'sid=private-secret')
  await hidden.close()
  await tab.visit(`${api.origin}/echo?tab=1`)
  assert.equal(receivedCookie(api, '/echo'), 'sid=private-tab')
  await tab.close()
  await delay(500)
  assert.doesNotMatch((await panel.evaluate(storedText)).session, /private-secret/)
  hidden = await openPanel(firefox, true)
  assert.equal(await hidden.cookieSentTo(api), undefined)
  await hidden.close()
  assert.equal(await panel.cookieSentTo(api), 'sid=normal')
}

/** Wait up to 10 seconds until the server holds the response of a path. */
async function held(server, path) {
  for (let attempt = 0; attempt < 200 && !server.held.has(path); attempt += 1) await delay(50)
  assert.ok(server.held.has(path), `The server holds no response for ${path}`)
}

/** Cancel during a later redirect step. The cookie of the first step stays. */
async function cancelAfterRedirect({panel, api}) {
  await panel.fill('#request-url', cookieUrl(api.origin, '/redirect-to', ['sid=1; Path=/'], {to: '/hold/later'}))
  await panel.click('#send-request')
  await held(api, '/hold/later')
  assert.equal(receivedCookie(api, '/hold/later'), 'sid=1')
  await panel.click('#send-request')
  assert.equal(await panel.evaluate(finishedRequest), 'Request canceled.')
  assert.equal(await panel.cookieSentTo(api), 'sid=1')
}

/** Use one time limit of 30 seconds for the whole redirect chain. */
async function timeoutAfterRedirect({panel, api}) {
  await panel.fill('#request-url', cookieUrl(api.origin, '/redirect-to', ['sid=1; Path=/'], {to: '/hold/timeout'}))
  await panel.click('#send-request')
  assert.match(await panel.evaluate(finishedRequest), /timed out after 30 seconds/)
  assert.equal(await panel.cookieSentTo(api), 'sid=1')
}

/** Close a private panel before a slow response arrives. The request must appear in no history. */
async function privateRunningRequest({firefox, panel, api}) {
  const keeper = await openWindow(firefox, true)
  const hidden = await openPanel(firefox, true)
  await hidden.fill('#request-url', `${api.origin}/hold/private?token=running-secret`)
  await hidden.click('#send-request')
  await held(api, '/hold/private')
  await hidden.close()
  api.release('/hold/private')
  await delay(1000)
  const reopened = await openPanel(firefox, true)
  assert.deepEqual(await reopened.history(), [])
  const stored = await panel.evaluate(storedText)
  assert.doesNotMatch(stored.local + stored.session, /running-secret/)
  await reopened.close()
  await keeper.close()
}

const cases = {
  'sends the cookies of a login with the next request': login,
  'saves and shows the cookies of a redirect, also in history': redirectLogin,
  'never sends or changes the cookies of the browser': browserIsolation,
  'sends and saves no cookies when the request turns them off': cookiesOff,
  'sends no cookies of the first host after a redirect to another host': otherHost,
  'sends only the cookies of its own host and port with 300 parallel requests': parallelRequests,
  'loses no cookie of one hundred logins': manyLogins,
  'keeps private cookies, history, and drafts apart and deletes them': privateWindows,
  'saves no private request that ends after its panel closed': privateRunningRequest,
  'cancels a request during a later redirect step': cancelAfterRedirect,
  'times out during a later redirect step': timeoutAfterRedirect
}

/** Run one case with a new server and an empty jar, print its result, and return true when it passes. */
async function runCase(firefox, name, check) {
  const api = new TestHttpServer()
  await api.start()
  try {
    const panel = await openPanel(firefox)
    await clearCookies(panel)
    await panel.click('#clear-request')
    await check({firefox, panel, api})
    await panel.close()
    console.log(`PASS: ${name}`)
    return true
  } catch (error) {
    console.error(`FAIL: ${name}`, error)
    return false
  } finally {
    await api.close()
  }
}

/** After Firefox restarts, keep the cookies with an expiry date and delete the session cookies. */
async function checkRestart(firefox, profile) {
  const api = new TestHttpServer()
  await api.start()
  let current = firefox
  try {
    const panel = await openPanel(current)
    await clearCookies(panel)
    await panel.send(cookieUrl(api.origin, '/echo', ['session=1; Path=/', 'kept=2; Path=/; Max-Age=3600']))
    assert.deepEqual(sortedCookies(await panel.cookieSentTo(api)), ['kept=2', 'session=1'])
    await current.stop()
    current = (await startFirefox(profile)).firefox
    const reopened = await openPanel(current)
    assert.equal(await reopened.cookieSentTo(api), 'kept=2')
    console.log('PASS: deletes session cookies when the browser closes')
    return true
  } catch (error) {
    console.error('FAIL: deletes session cookies when the browser closes', error)
    return false
  } finally {
    await current.stop()
    await api.close()
  }
}

const profile = await mkdtemp(join(tmpdir(), 'browsercurl-firefox-'))
try {
  const {firefox, version} = await startFirefox(profile)
  console.log(`Firefox ${version}`)
  const results = []
  for (const [name, check] of Object.entries(cases)) results.push(await runCase(firefox, name, check))
  results.push(await checkRestart(firefox, profile))
  if (results.includes(false)) process.exitCode = 1
} finally {
  await rm(profile, {recursive: true, force: true, maxRetries: 5})
}
