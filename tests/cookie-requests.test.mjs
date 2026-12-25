/** Unit tests for cookies in requests, redirects, and private windows, with a simulated network and extension storage. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createCookieJars, createCookieMessageHandler, watchPrivateWindows} from '../src/cookies/cookie-service.ts'
import {createFirefoxHeaderRuleRunner} from '../src/requests/header-rules.ts'
import {HISTORY_KEY_PREFIX} from '../src/history/request-store.ts'
import {extensionEvent, storageFixture} from './helpers/extension-storage.mjs'
import {startChain} from './helpers/request-chain.mjs'

/** Create a response whose Set-Cookie values are visible only in the browser's report. */
function responseWith(...setCookies) {
  return Object.assign(new Response('ok'), {setCookies})
}

/** Create a redirect report with Set-Cookie values. */
function redirectWith(status, location, ...setCookies) {
  const headers = [['location', location], ...setCookies.map((value) => ['set-cookie', value])]
  return {status, location, headers}
}

/** Return the Cookie header of each request in a chain. */
function sentCookies(sent) {
  return sent.map(({rules}) => rules.cookie)
}

test('sends no request with the cookies of the browser', async (context) => {
  const steps = [redirectWith(307, 'https://b.test/', 'a=1'), {status: 302, location: '/end'}, responseWith('b=2')]
  for (const options of [{isPrivate: false}, {isPrivate: true}]) {
    for (const protocol of [undefined, {disableCookies: true}, {maxRedirects: 5}]) {
      const {sent, result} = startChain(context, steps, {protocol, headers: [['Cookie', 'typed=1']]}, options)
      await result
      assert.deepEqual(sent.map(({credentials}) => credentials), ['omit', 'omit', 'omit'])
    }
  }
})

test('saves and sends cookies at each step of a redirect', async (context) => {
  const steps = [
    redirectWith(302, '/home', 'sid=1; Path=/', 'other=2; Path=/admin'), redirectWith(302, 'https://b.test/', 'sid=3; Path=/'),
    redirectWith(302, 'https://a.test/end', 'b=4'), responseWith('last=5')
  ]
  const {sent, result} = startChain(context, steps, {headers: [['Cookie', 'typed=1']]})
  const {response} = await result
  assert.deepEqual(sentCookies(sent), ['typed=1', 'typed=1; sid=1', undefined, 'sid=3'])
  assert.deepEqual(response.redirectCookies, [
    {step: 1, status: 302, url: 'https://a.test/start', values: ['sid=1; Path=/', 'other=2; Path=/admin']},
    {step: 2, status: 302, url: 'https://a.test/home', values: ['sid=3; Path=/']},
    {step: 3, status: 302, url: 'https://b.test/', values: ['b=4']}
  ])
  assert.deepEqual(response.headers.filter(([name]) => name === 'set-cookie'), [['set-cookie', 'last=5']])
  assert.equal(response.cookieProblem, undefined)
})

test('leaves the saved cookies alone when the request turns them off', async (context) => {
  const first = startChain(context, [responseWith('sid=1')])
  await first.result
  const before = structuredClone([...first.storage.sessionValues])
  const steps = [redirectWith(302, '/end', 'sid=2'), responseWith('sid=3')]
  const request = {protocol: {disableCookies: true}, headers: [['Cookie', 'typed=1']]}
  const {sent, result} = startChain(context, steps, request, {storage: first.storage})
  const {response} = await result
  assert.deepEqual(sentCookies(sent), ['typed=1', 'typed=1'])
  assert.deepEqual([...first.storage.sessionValues], before)
  assert.deepEqual(response.redirectCookies[0].values, ['sid=2'])
  assert.deepEqual(response.headers.at(-1), ['set-cookie', 'sid=3'])
})

test('does not send saved cookies when the automatic Cookie header is off, but still saves them', async (context) => {
  const {sent, result, storage} = startChain(
    context, [redirectWith(302, '/end', 'sid=1'), responseWith()], {headers: [], protocol: {disabledHeaders: ['cookie']}}
  )
  await result
  assert.deepEqual(sentCookies(sent), [undefined, undefined])
  assert.match(JSON.stringify([...storage.sessionValues]), /"sid"/)
})

test('keeps the cookies and the requests of private windows separate and out of local storage', async (context) => {
  const normal = startChain(context, [responseWith('sid=normal')])
  await normal.result
  const {storage} = normal
  const localBefore = structuredClone([...storage.values])
  const login = startChain(context, [responseWith('sid=private; Max-Age=60')], {}, {storage, isPrivate: true})
  assert.equal((await login.result).type, 'response')
  const next = startChain(context, [responseWith()], {}, {storage, isPrivate: true})
  await next.result
  assert.deepEqual(sentCookies(next.sent), ['sid=private'])
  assert.deepEqual([...storage.values], localBefore)
  assert.equal(localBefore.filter(([key]) => key.startsWith(HISTORY_KEY_PREFIX)).length, 1)
  const again = startChain(context, [responseWith()], {}, {storage})
  await again.result
  assert.deepEqual(sentCookies(again.sent), ['sid=normal'])
})

test('shows a redirect status without a Location header', async (context) => {
  const report = {status: 302, location: undefined, headers: [['x-a', '1'], ['set-cookie', 'sid=1']]}
  const {sent, result} = startChain(context, [report])
  const {response} = await result
  assert.equal(sent.length, 1)
  assert.deepEqual([response.status, response.body, response.isRedirectWithoutTarget], [302, '', true])
  assert.deepEqual(response.headers, report.headers)
})

test('waits for a late browser report, and names cookies that can be missing', async (context) => {
  /** Report the response only after fetch() returned. */
  function lateReport(_init, options) {
    setTimeout(() => options.recordResponse({status: 200, statusText: '', headers: [['set-cookie', 'late=1']]}), 50)
    return Object.assign(new Response('ok'), {isUnreported: true})
  }
  const late = await startChain(context, [lateReport]).result
  assert.deepEqual(late.response.headers.at(-1), ['set-cookie', 'late=1'])
  assert.equal(late.response.cookieProblem, undefined)
  const missing = await startChain(context, [Object.assign(new Response('ok'), {isUnreported: true})]).result
  assert.equal(missing.response.cookieProblem, 'not-reported')
})

test('does not send when the saved cookies cannot be read, and warns when cookies cannot be saved', async (context) => {
  const storage = storageFixture()
  storage.values.set('browsercurl.cookies', 7)
  const unreadable = startChain(context, [responseWith()], {}, {storage})
  assert.match((await unreadable.result).message, /^Could not read the saved cookies, so nothing was sent to https:\/\/a\.test\./)
  assert.equal(unreadable.sent.length, 0)
  /** Fail the next storage write, which saves the cookies. */
  function failingStorage() {
    chain.storage.failNextWrite = true
    return responseWith('sid=1')
  }
  const chain = startChain(context, [failingStorage])
  assert.equal((await chain.result).response.cookieProblem, 'not-saved')
})

test('splits the Set-Cookie values that Firefox joins with line breaks', async () => {
  const listeners = {}
  /** Create an event that keeps its listener for the test. */
  function event(name) { return {addListener(listener) { listeners[name] = listener }} }
  globalThis.browser = {webRequest: {
    onBeforeSendHeaders: event('before'), onSendHeaders: event('sent'), onHeadersReceived: event('received'),
    onErrorOccurred: event('failed')
  }}
  const value = 'a=1; Expires=Tue, 01 Jan 2030 00:00:00 GMT\nb=2'
  let reported
  /** Report one response to the running request. */
  async function send([[name, marker]]) {
    listeners.before({requestId: '1', url: 'https://a.test/', requestHeaders: [{name, value: marker}]})
    listeners.received({requestId: '1', statusCode: 200, responseHeaders: [{name: 'Set-Cookie', value}, {name: 'X-A', value: '1'}]})
  }
  const run = createFirefoxHeaderRuleRunner()
  await run(new URL('https://a.test/'), [], send, () => {}, {recordResponse: (response) => { reported = response }})
  assert.deepEqual(reported.headers, [
    ['set-cookie', 'a=1; Expires=Tue, 01 Jan 2030 00:00:00 GMT'], ['set-cookie', 'b=2'], ['x-a', '1']
  ])
})

/** Simulate the browser's window list and events. */
function windowsFixture(storage) {
  const windows = [{incognito: false}]
  const events = {onRemoved: extensionEvent(), onCreated: extensionEvent()}
  storage.chrome.windows = {...events, getAll: (callback) => queueMicrotask(() => callback(windows))}
  return {windows, ...events}
}

test('deletes the private cookies and stops private requests only after the last private window closes', async (context) => {
  const storage = storageFixture()
  const browserWindows = windowsFixture(storage)
  browserWindows.windows.push({incognito: true}, {incognito: true})
  const held = Promise.withResolvers()
  const started = Promise.withResolvers()
  /** Hold the request until it is canceled. */
  function heldStep({signal}) {
    signal.addEventListener('abort', () => held.reject(new DOMException('Aborted', 'AbortError')), {once: true})
    started.resolve()
    return held.promise
  }
  const running = startChain(context, [heldStep], {}, {storage, isPrivate: true})
  await started.promise
  const jars = createCookieJars()
  await jars.private.saveResponseCookies(new URL('https://a.test/'), ['sid=1'], new AbortController().signal)
  await jars.normal.saveResponseCookies(new URL('https://a.test/'), ['sid=2'], new AbortController().signal)
  watchPrivateWindows(jars.private, running.cancelPrivateRequests)
  browserWindows.windows.pop()
  browserWindows.onRemoved.emit(1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal((await jars.private.list()).length, 1)
  browserWindows.windows.pop()
  browserWindows.onRemoved.emit(2)
  assert.equal((await running.result).message, 'Request canceled.')
  assert.deepEqual(await jars.private.list(), [])
  assert.equal((await jars.normal.list()).length, 1)
})

test('answers cookie messages only for extension pages', async () => {
  const storage = storageFixture()
  globalThis.chrome = storage.chrome
  const jars = createCookieJars()
  const handle = createCookieMessageHandler(jars)
  const sender = {id: 'test-extension', url: 'chrome-extension://test-extension/sidebar/index.html'}
  /** Send one message and wait for its answer. */
  function ask(message) { return new Promise((resolve) => assert.equal(handle(message, sender, resolve), true)) }
  await jars.private.saveResponseCookies(new URL('https://a.test/x'), ['sid=1'], new AbortController().signal)
  assert.deepEqual(await ask({type: 'list-cookies', isPrivate: false}), {cookies: []})
  const {cookies: [cookie]} = await ask({type: 'list-cookies', isPrivate: true})
  assert.equal(cookie.value, '1')
  assert.deepEqual(await ask({type: 'clear-cookies', isPrivate: false}), {})
  assert.equal((await ask({type: 'list-cookies', isPrivate: true})).cookies.length, 1)
  assert.deepEqual(await ask({type: 'delete-cookie', isPrivate: true, cookie}), {})
  assert.deepEqual(await ask({type: 'list-cookies', isPrivate: true}), {cookies: []})
  storage.failNextRead = true
  assert.match((await ask({type: 'list-cookies', isPrivate: true})).error, /^Could not read the saved cookies/)
  assert.equal(handle({type: 'list-cookies', isPrivate: true}, {...sender, url: 'https://a.test/'}, assert.fail), false)
  assert.equal(handle({type: 'cancel-http-request', id: '1'}, sender, assert.fail), false)
})
