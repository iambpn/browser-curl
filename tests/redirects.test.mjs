/** Unit tests for redirect chains with a simulated network that reports redirects like the browser does. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createChromiumHeaderRuleRunner, createFirefoxHeaderRuleRunner} from '../src/requests/header-rules.ts'
import {createHttpRequestHandlers} from '../src/requests/http-runner.ts'
import {HTTP_REQUEST_PORT, REQUEST_TIMEOUT_MS} from '../src/requests/http-messages.ts'
import {nextRedirectHop, withheldCredentials} from '../src/requests/redirects.ts'
import {extensionEvent, savedFixture, storageFixture} from './helpers/extension-storage.mjs'

/** Create an opaque redirect, which is what fetch() returns for a redirect that it does not follow. */
function opaqueRedirect() {
  return Object.defineProperty(new Response(null), 'type', {value: 'opaqueredirect'})
}

/**
 * Send one request through the background with scripted server answers.
 * Each step is a redirect report, a Response, or a function that returns one of them.
 * The function receives the fetch options and the options of the header rule runner.
 */
function startChain(context, steps, request = {}) {
  const storage = storageFixture()
  globalThis.chrome = storage.chrome
  const sent = []
  let options
  /** Record the header rules of each request and remember its redirect receiver. */
  function runner(_url, ruleHeaders, send, _record, runnerOptions) {
    options = {...runnerOptions, ruleHeaders}
    return send([])
  }
  /** Answer each request with the next step and record what was sent. */
  async function fetch(url, init) {
    const step = steps[sent.length]
    sent.push({
      url: url.href, method: init.method, body: init.body, headers: Object.fromEntries(init.headers),
      rules: Object.fromEntries(options.ruleHeaders), removed: options.removedHeaders, redirect: init.redirect
    })
    const answer = typeof step === 'function' ? await step(init, options) : step
    if (answer instanceof Response) return answer
    options.recordRedirect({statusText: 'Found', headers: [['location', answer.location]], isInternal: false, ...answer})
    return opaqueRedirect()
  }
  context.mock.method(globalThis, 'fetch', fetch)
  const {handleHttpPort, handleControlMessage} = createHttpRequestHandlers(runner)
  const reply = Promise.withResolvers()
  const port = {
    name: HTTP_REQUEST_PORT,
    sender: {id: 'test-extension', url: 'chrome-extension://test-extension/sidebar/index.html'},
    onMessage: extensionEvent(), onDisconnect: extensionEvent(), postMessage: reply.resolve,
    /** Accept the background's disconnect after the reply. */
    disconnect() {}
  }
  handleHttpPort(port)
  const saved = savedFixture()
  const payload = {...saved.request, url: 'https://a.test/start', ...request}
  port.onMessage.emit({type: 'send', id: saved.id, editor: saved.editor, request: payload})
  return {sent, result: reply.promise, handleControlMessage, sender: port.sender, id: saved.id}
}

/** Follow redirects in BrowserCurl for a request without settings, and name each credential that a redirect leaves out. */
async function defaultRequest(context) {
  const headers = [['Authorization', 'Bearer secret'], ['Cookie', 'a=1'], ['X-Api-Key', 'typed']]
  const steps = [
    {status: 302, location: 'https://b.test/'}, {status: 302, location: 'https://a.test/back'}, new Response('ok')
  ]
  const {sent, result} = startChain(context, steps, {headers})
  const {response} = await result
  assert.deepEqual(sent.map(({redirect}) => redirect), ['manual', 'manual', 'manual'])
  assert.deepEqual(sent.map(({method}) => method), ['POST', 'GET', 'GET'])
  assert.deepEqual(sent.map((hop) => [hop.headers.authorization, hop.rules.cookie, hop.headers['x-api-key']]), [
    ['Bearer secret', 'a=1', 'typed'], [undefined, undefined, 'typed'], [undefined, undefined, 'typed']
  ])
  assert.deepEqual(response.withheldHeaders, [{names: ['cookie', 'authorization'], origin: 'https://b.test'}])
}
test('follows redirects without settings and names credentials that stay away after a return', defaultRequest)

/** Return the redirect itself, also when fetch() fails because the target is an app address. */
async function stopAtRedirect(context) {
  const protocol = {followRedirects: false}
  const {sent, result} = startChain(context, [{status: 302, location: '/next?a=1'}], {protocol})
  const {response} = await result
  assert.equal(sent.length, 1)
  assert.equal(sent[0].redirect, 'manual')
  assert.equal(response.status, 302)
  assert.equal(response.statusText, 'Found')
  assert.equal(response.redirectTarget, 'https://a.test/next?a=1')
  assert.deepEqual(response.headers, [['location', '/next?a=1']])
}
test('stops at a redirect and reports its status and target', stopAtRedirect)

/** Allow the exact maximum, and count no further request after it. */
async function redirectLimit(context) {
  const step = {status: 302, location: '/again'}
  const allowed = startChain(context, [step, step, new Response('end')], {protocol: {maxRedirects: 2}})
  assert.equal((await allowed.result).response.body, 'end')
  const stopped = startChain(context, [step, step, step], {protocol: {maxRedirects: 2}})
  assert.equal(
    (await stopped.result).message,
    'Stopped after 2 redirects, the maximum for this request. The next redirect goes to https://a.test/again.'
  )
  assert.equal(stopped.sent.length, 3)
  const none = startChain(context, [step], {protocol: {maxRedirects: 0}})
  assert.match((await none.result).message, /^Stopped after 0 redirects/)
  const steps = Array(30).fill(step)
  const byDefault = startChain(context, steps, {protocol: {removeRefererHeaderOnRedirect: true}})
  assert.match((await byDefault.result).message, /^Stopped after 20 redirects/)
}
test('stops after the maximum number of redirects', redirectLimit)

/** Match the browser's method changes, and keep the method and body only when the setting asks for it. */
function redirectMethods() {
  const headers = [['Content-Type', 'text/plain'], ['X-Kept', '1']]
  const cases = [
    [301, 'POST', 'GET'], [302, 'POST', 'GET'], [303, 'POST', 'GET'], [307, 'POST', 'POST'], [308, 'POST', 'POST'],
    [302, 'PUT', 'PUT'], [303, 'DELETE', 'GET'], [303, 'HEAD', 'HEAD']
  ]
  for (const [status, method, expected] of cases) {
    const hop = {method, url: new URL('https://a.test/'), headers, body: 'data'}
    const next = nextRedirectHop(hop, new URL('https://a.test/b'), status, {})
    assert.equal(next.method, expected, `${status} ${method}`)
    assert.equal(next.body, expected === method ? 'data' : undefined)
    assert.equal(next.headers.length, expected === method ? 2 : 1)
    const kept = nextRedirectHop(hop, new URL('https://a.test/b'), status, {followOriginalHttpMethod: true})
    assert.deepEqual([kept.method, kept.body, kept.headers], [method, 'data', headers])
  }
}
test('changes the method like a browser unless the original method is kept', redirectMethods)

/** Drop every credential when the host, port, or protocol changes, and never restore it later in the chain. */
async function credentials(context) {
  const headers = [
    ['Authorization', 'Bearer secret'], ['Cookie', 'a=1'], ['X-Key', 'key'], ['X-Kept', '1']
  ]
  const steps = [
    {status: 307, location: '/same'}, {status: 307, location: 'https://b.test/'},
    {status: 307, location: 'https://a.test/back'}, () => new Response('ok')
  ]
  const request = {headers, credentialHeaders: ['X-Key']}
  for (const isKept of [false, true]) {
    const protocol = isKept ? {followAuthorizationHeader: true} : {maxRedirects: 9}
    const {sent, result} = startChain(context, steps, {...request, protocol})
    const {response} = await result
    const names = isKept ? ['cookie', 'x-key'] : ['cookie', 'x-key', 'authorization']
    assert.deepEqual(response.withheldHeaders, [{names, origin: 'https://b.test'}])
    assert.equal(sent.length, 4)
    for (const hop of sent.slice(0, 2)) {
      assert.deepEqual([hop.headers.authorization, hop.rules.cookie, hop.headers['x-key']], ['Bearer secret', 'a=1', 'key'])
    }
    for (const hop of sent.slice(2)) {
      assert.equal(hop.headers.authorization, isKept ? 'Bearer secret' : undefined)
      assert.deepEqual([hop.rules.cookie, hop.headers['x-key'], hop.headers['x-kept']], [undefined, undefined, '1'])
    }
  }
  for (const address of ['http://a.test/', 'https://a.test:8443/', 'https://sub.a.test/']) {
    const names = withheldCredentials(new URL('https://a.test/'), new URL(address), headers)
    assert.deepEqual(names, ['cookie', 'authorization'], address)
  }
  const upgrade = withheldCredentials(new URL('http://a.test/'), new URL('https://a.test/'), headers, {}, ['X-Key'])
  assert.deepEqual(upgrade, ['authorization'])
}
test('sends credentials only to the original host, port, and protocol', credentials)

/** Replace a typed Referer with the previous address, without its query for another server, and keep User-Agent. */
async function previousAddress(context) {
  const headers = [['Referer', 'https://ref.test/'], ['User-Agent', 'typed/1']]
  const steps = [
    {status: 302, location: '/same?token=2'}, {status: 302, location: 'https://b.test/x?y=3'},
    {status: 302, location: 'http://b.test/end'}, new Response('ok')
  ]
  const {sent, result} = startChain(context, steps, {url: 'https://a.test/start?token=1', headers})
  const {response} = await result
  assert.deepEqual(sent.map(({rules}) => rules.referer), [
    'https://ref.test/', 'https://a.test/start?token=1', 'https://a.test/same', 'https://b.test/x'
  ])
  assert.deepEqual(sent.map(({rules}) => rules['user-agent']), ['typed/1', 'typed/1', 'typed/1', 'typed/1'])
  assert.equal(response.withheldHeaders, undefined)
}
test('sends the previous address as Referer and keeps a typed User-Agent', previousAddress)

/** Send Referer once, and remove an automatic header from every request unless the user entered it. */
async function headersPerHop(context) {
  const protocol = {removeRefererHeaderOnRedirect: true, disabledHeaders: ['accept', 'user-agent', 'accept-encoding']}
  const headers = [['Referer', 'https://ref.test/'], ['User-Agent', 'typed/1'], ['Accept-Encoding', 'gzip']]
  const {sent, result} = startChain(context, [{status: 302, location: 'https://b.test/'}, new Response('ok')], {headers, protocol})
  await result
  assert.deepEqual(sent.map(({rules}) => rules.referer), ['https://ref.test/', undefined])
  assert.deepEqual(sent.map(({rules}) => rules['user-agent']), ['typed/1', 'typed/1'])
  assert.deepEqual(sent.map(({removed}) => removed), [['accept', 'accept-encoding'], ['accept', 'accept-encoding']])
}
test('applies the referrer and automatic header settings to each request of a chain', headersPerHop)

/** Follow the browser's own upgrade to https without counting it or dropping credentials. */
async function browserUpgrade(context) {
  const steps = [
    {status: 307, location: 'https://a.test/start', isInternal: true},
    {status: 302, location: 'https://a.test/end'}
  ]
  const request = {url: 'http://a.test/start', protocol: {followRedirects: false}}
  const {sent, result} = startChain(context, steps, request)
  const {response} = await result
  assert.equal(sent[1].headers.authorization, 'Bearer test-token')
  assert.equal(sent[1].method, 'POST')
  assert.deepEqual([response.status, response.url], [302, 'https://a.test/start'])
}
test('does not treat a browser upgrade to https as a redirect from the server', browserUpgrade)

/** Remove credentials when the browser itself changes the port or leaves https, and stop an endless loop. */
async function unsafeInternalRedirects(context) {
  const headers = [['Authorization', 'Bearer secret'], ['Cookie', 'a=1'], ['X-Key', 'key']]
  for (const location of ['https://a.test:8443/', 'http://a.test/']) {
    const steps = [{status: 307, location, isInternal: true}, new Response('ok')]
    const {sent, result} = startChain(context, steps, {headers, credentialHeaders: ['X-Key']})
    const {response} = await result
    assert.deepEqual([sent[1].headers, sent[1].rules], [{}, {}])
    assert.deepEqual(response.withheldHeaders[0].names, ['cookie', 'x-key', 'authorization'])
  }
  const loop = startChain(context, Array(30).fill({status: 307, location: '/again', isInternal: true}))
  assert.match((await loop.result).message, /^Stopped after 20 redirects/)
  assert.equal(loop.sent.length, 21)
}
test('protects credentials and limits redirects that the browser makes itself', unsafeInternalRedirects)

/** Explain redirects to addresses that an extension cannot request, and name the request that failed to connect. */
async function failedTargets(context) {
  for (const location of ['myapp://callback?code=1', 'https://user:pass@b.test/', 'http://[']) {
    const {sent, result} = startChain(context, [{status: 302, location}], {protocol: {maxRedirects: 5}})
    assert.match((await result).message, /^The server redirects to .+, but BrowserCurl cannot open this address\.$/)
    assert.equal(sent.length, 1)
  }
  /** Fail like fetch() does when a server is not available. */
  function offline() { throw new TypeError('Failed to fetch') }
  const {result} = startChain(context, [{status: 302, location: 'https://b.test/'}, offline], {protocol: {maxRedirects: 5}})
  assert.match((await result).message, /^Could not connect to https:\/\/b\.test\/\./)
}
test('explains redirect targets that cannot be requested', failedTargets)

/** Name the credentials that a redirect left out when the next request fails, times out, or reaches the limit. */
async function withheldBeforeFailure(context) {
  const request = {headers: [['Authorization', 'Bearer secret']]}
  const withheld = [{names: ['authorization'], origin: 'https://b.test'}]
  const step = {status: 302, location: 'https://b.test/'}
  /** Fail like fetch() does when a server is not available. */
  function offline() { throw new TypeError('Failed to fetch') }
  const failed = await startChain(context, [step, offline], request).result
  assert.deepEqual([failed.type, failed.withheldHeaders], ['error', withheld])
  const limited = await startChain(context, [step, step], {...request, protocol: {maxRedirects: 1}}).result
  assert.deepEqual([limited.type, limited.withheldHeaders], ['error', withheld])
  assert.equal('withheldHeaders' in await startChain(context, [offline], request).result, false)
}
test('names withheld credentials after a failed redirect', withheldBeforeFailure)

/** Hold a request until its signal aborts, and tell the test that it started. */
function heldStep() {
  const started = Promise.withResolvers()
  /** Reject like fetch() when the signal aborts. */
  function step({signal}) {
    const pending = Promise.withResolvers()
    signal.addEventListener('abort', () => pending.reject(new DOMException('Aborted', 'AbortError')), {once: true})
    started.resolve()
    return pending.promise
  }
  return {step, started: started.promise}
}

/** Use one time limit for the whole chain, not a new limit for each redirect. */
async function chainTimeout(context) {
  context.mock.timers.enable({apis: ['setTimeout', 'setInterval']})
  const held = heldStep()
  /** Use up all but the last millisecond before the redirect arrives. */
  function slowRedirect() {
    context.mock.timers.tick(REQUEST_TIMEOUT_MS - 1)
    return {status: 307, location: '/held'}
  }
  const {result, sent} = startChain(context, [slowRedirect, held.step], {protocol: {maxRedirects: 5}})
  await held.started
  context.mock.timers.tick(1)
  assert.match((await result).message, /timed out after 30 seconds/)
  assert.equal(sent.length, 2)
}
test('applies the timeout to the whole chain of redirects', chainTimeout)

/** Cancel during a later request of the chain. */
async function chainCancel(context) {
  const held = heldStep()
  const chain = startChain(context, [{status: 307, location: '/held'}, held.step], {protocol: {maxRedirects: 5}})
  await held.started
  chain.handleControlMessage({type: 'cancel-http-request', id: chain.id}, chain.sender, () => {})
  assert.equal((await chain.result).message, 'Request canceled.')
}
test('cancels a request after it followed a redirect', chainCancel)

/** Remove automatic headers and report a redirect through simulated Firefox events. This does not test real Firefox. */
async function firefoxRunner() {
  const listeners = {}
  /** Create an event that keeps its listener for the test. */
  function event(name) { return {addListener(listener) { listeners[name] = listener }} }
  globalThis.browser = {webRequest: {
    onBeforeSendHeaders: event('before'), onSendHeaders: event('sent'), onHeadersReceived: event('received'),
    onErrorOccurred: event('failed')
  }}
  const run = createFirefoxHeaderRuleRunner()
  const redirects = []
  /** Pass one request through the listeners in the browser's order. */
  async function send([[name, value]]) {
    const requestHeaders = [{name, value}, {name: 'Accept', value: '*/*'}, {name: 'User-Agent', value: 'Firefox'}, {name: 'X-A', value: '1'}]
    const change = listeners.before({requestId: '7', url: 'https://a.test/', requestHeaders})
    listeners.sent({requestId: '7', requestHeaders: change.requestHeaders})
    listeners.received({requestId: '7', statusCode: 302, statusLine: 'HTTP/1.1 302 Found', responseHeaders: [{name: 'Location', value: '/b'}]})
    listeners.received({requestId: '7', statusCode: 302, responseHeaders: [{name: 'Location', value: '/\u00c3\u00a9'}]})
    listeners.failed({requestId: '7'})
    listeners.failed({requestId: 'other'})
    return change.requestHeaders
  }
  const headers = await run(new URL('https://a.test/'), [['user-agent', 'typed']], send, () => {}, {
    removedHeaders: ['accept'], recordRedirect: (redirect) => redirects.push(redirect)
  })
  assert.deepEqual(headers, [{name: 'X-A', value: '1'}, {name: 'user-agent', value: 'typed'}])
  assert.deepEqual(redirects, [
    {status: 302, statusText: 'Found', headers: [['location', '/b']], location: '/b', isInternal: false},
    {status: 302, statusText: '', headers: [['location', '/\u00c3\u00a9']], location: '/%C3%A9', isInternal: false},
    undefined
  ])
}
test('removes headers and reports redirects and failures with simulated Firefox events', firefoxRunner)

/** Remove typed headers from a redirect that Firefox follows to another host, and set them again on the first host. */
async function firefoxRedirectedHeaders() {
  const listeners = {}
  /** Create an event that keeps its listener for the test. */
  function event(name) { return {addListener(listener) { listeners[name] = listener }} }
  globalThis.browser = {webRequest: {
    onBeforeSendHeaders: event('before'), onSendHeaders: event('sent'), onHeadersReceived: event('received'),
    onErrorOccurred: event('failed')
  }}
  const run = createFirefoxHeaderRuleRunner()
  /** Rewrite the request for each address. Each request starts with the headers of the request before it, as in Firefox. */
  async function send([[name, value]]) {
    let requestHeaders = [{name, value}]
    const requests = []
    for (const url of ['https://a.test/', 'https://sub.a.test/', 'https://a.test/end', 'http://a.test/']) {
      requestHeaders = listeners.before({requestId: '8', url, requestHeaders}).requestHeaders
      requests.push(Object.fromEntries(requestHeaders.map((header) => [header.name, header.value])))
    }
    return requests
  }
  const typed = {cookie: 'a=1', dnt: '1'}
  const requests = await run(new URL('https://a.test/'), Object.entries(typed), send, () => {})
  assert.deepEqual(requests, [typed, {}, typed, {}])
  assert.deepEqual(listeners.before({requestId: '8', url: 'https://a.test/', requestHeaders: []}), {})
}
test('limits typed headers to the first host with simulated Firefox events', firefoxRedirectedHeaders)

/** Report a connection failure as soon as the browser reports it, without the wait for a redirect report. */
async function promptFailure(context) {
  context.mock.timers.enable({apis: ['setTimeout', 'setInterval']})
  /** Fail like fetch() does, after the browser reported the failure. */
  function offline(_init, options) {
    options.recordRedirect(undefined)
    throw new TypeError('Failed to fetch')
  }
  const {result} = startChain(context, [offline], {protocol: {maxRedirects: 5}})
  assert.match((await result).message, /^Could not connect to https:\/\/a\.test\/start\./)
}
test('reports a connection failure without waiting for a redirect', promptFailure)

/** Create a Chromium runner with simulated browser APIs. Return it with its event listeners and the active rules. */
function chromiumListeners() {
  const listeners = {}
  /** Create an event that keeps its listener for the test. */
  function event(name) { return {addListener(listener) { listeners[name] = listener }} }
  let active = []
  globalThis.chrome = {
    runtime: {id: 'test-extension', getURL: () => 'chrome-extension://test-extension/'},
    declarativeNetRequest: {
      HeaderOperation: {SET: 'set', REMOVE: 'remove'}, ResourceType: {}, RuleActionType: {},
      getSessionRules: async () => [],
      updateSessionRules: async ({addRules = [], removeRuleIds = []}) => {
        active = [...active.filter(({id}) => !removeRuleIds.includes(id)), ...addRules]
      }
    },
    webRequest: Object.fromEntries([
      'onBeforeRequest', 'onSendHeaders', 'onHeadersReceived', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred'
    ].map((name) => [name, event(name)]))
  }
  const run = createChromiumHeaderRuleRunner()
  return {...listeners, run, activeRules: () => active}
}

/** Return the simulated Chromium rules that are active while a request to the address runs. */
async function chromiumRules(address, headers) {
  const {run, activeRules} = chromiumListeners()
  const rules = await run(new URL(address), headers, async () => activeRules(), () => {})
  assert.deepEqual(activeRules(), [])
  return rules
}

/** Treat a redirect address that is not UTF-8 as a redirect from the server, through simulated Chromium events. */
async function chromiumBinaryLocation() {
  const listeners = chromiumListeners()
  const redirects = []
  /** Report the request, the server's redirect, and the redirect event that follows it. */
  async function send() {
    const initiator = new URL(chrome.runtime.getURL('')).origin
    const details = {requestId: '1', initiator, url: 'https://a.test/'}
    listeners.onBeforeRequest(details)
    const {buffer} = Uint8Array.of(47, 233)
    listeners.onHeadersReceived({requestId: '1', statusCode: 302, responseHeaders: [{name: 'location', binaryValue: buffer}]})
    listeners.onHeadersReceived({requestId: '1', statusCode: 302, responseHeaders: [{name: 'Location', value: '/\u00e9'}]})
  }
  await listeners.run(new URL('https://a.test/'), [], send, () => {}, {recordRedirect: (redirect) => redirects.push(redirect)})
  assert.deepEqual(redirects.map(({location, isInternal}) => [location, isInternal]), [['/%E9', false], ['/\u00e9', false]])
}
test('reads a redirect address that is not UTF-8 with simulated Chromium events', chromiumBinaryLocation)

/** Limit typed headers to the same host and port, and never send them from https to http. */
async function chromiumHosts() {
  const cases = [
    ['https://a.test/x', ['https://a.test/', 'https://a.test/y?z'],
      ['http://a.test/', 'https://sub.a.test/', 'https://a.test:8443/', 'https://axtest/', 'https://b.test/https://a.test/']],
    ['http://a.test:81/', ['http://a.test:81/', 'https://a.test:81/'], ['http://a.test/', 'http://a.test:811/']],
    ['http://[::1]:81/', ['http://[::1]:81/y'], ['http://[::1]:82/']]
  ]
  for (const [address, matches, others] of cases) {
    const [originRule, headerRule] = await chromiumRules(address, [['cookie', 'a=1'], ['origin', 'https://typed.test']])
    const pattern = new RegExp(headerRule.condition.regexFilter)
    for (const url of matches) assert.match(url, pattern)
    for (const url of others) assert.doesNotMatch(url, pattern)
    assert.deepEqual(originRule.action.requestHeaders, [{header: 'origin', operation: 'remove'}])
    assert.ok(originRule.priority < headerRule.priority)
  }
}
test('limits typed headers in Chromium to the same host and port', chromiumHosts)
