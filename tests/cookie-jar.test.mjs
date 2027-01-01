/** Unit tests for the cookie rules, the storage of cookies, and the Cookie header, with simulated extension storage. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {withSavedCookies} from '../src/cookies/cookie-header.ts'
import {createCookieJars} from '../src/cookies/cookie-service.ts'
import {COOKIE_KEYS} from '../src/cookies/cookie-types.ts'
import {storageFixture} from './helpers/extension-storage.mjs'

const active = new AbortController().signal

/** Create empty jars over a new simulated extension storage. */
function emptyJars() {
  const storage = storageFixture()
  globalThis.chrome = storage.chrome
  return {storage, jars: createCookieJars(), jar: createCookieJars().normal}
}

/** Save the Set-Cookie values of a response from the address. */
function receive(jar, address, ...values) {
  return jar.saveResponseCookies(new URL(address), values, active)
}

/** Return the Cookie text that the jar sends to the address. */
async function sentTo(jar, address) {
  const cookies = await jar.cookiesFor(new URL(address))
  return cookies.map(({text}) => text).join('; ')
}

/** Return the cookies that the jar sends to the address in alphabetical order, for cookies that arrived together. */
async function sortedSentTo(jar, address) {
  const cookies = await sentTo(jar, address)
  return cookies.split('; ').sort().join('; ')
}

/** Check which addresses receive the cookies that a response from the first address set. */
async function expectSent(address, values, expected) {
  const {jar} = emptyJars()
  await receive(jar, address, ...values)
  for (const [target, cookies] of Object.entries(expected)) assert.equal(await sentTo(jar, target), cookies, target)
}

test('sends a cookie without Domain only to the same host', () => expectSent('https://example.com/', ['a=1'], {
  'https://example.com/': 'a=1', 'https://example.com:8443/': 'a=1', 'https://api.example.com/': '',
  'https://badexample.com/': '', 'https://com/': ''
}))

test('sends a cookie with Domain to subdomains, but not to a similar name', () =>
  expectSent('https://www.example.com/', ['a=1; Domain=example.com', 'b=2; Domain=.EXAMPLE.com'], {
    'https://example.com/': 'a=1; b=2', 'https://api.example.com/': 'a=1; b=2', 'https://badexample.com/': '',
    'https://example.com.evil.test/': ''
  }))

test('refuses a cookie for another site, a sibling host, or a shared ending', async () => {
  const {jar} = emptyJars()
  await receive(jar, 'https://www.example.co.uk/', 'a=1; Domain=co.uk', 'b=2; Domain=other.co.uk',
    'c=3; Domain=api.example.co.uk', 'd=4; Domain=uk', 'e=5; Domain=example.co.uk')
  await receive(jar, 'https://me.github.io/', 'f=6; Domain=github.io')
  const saved = await jar.list()
  assert.deepEqual(saved.map(({name}) => name), ['e'])
})

test('matches whole path segments and uses the folder of the address as the default path', () =>
  expectSent('https://example.com/shop/cart', ['a=1; Path=/api', 'b=2'], {
    'https://example.com/api': 'a=1', 'https://example.com/api/users': 'a=1', 'https://example.com/apiv2': '',
    'https://example.com/shop/list': 'b=2', 'https://example.com/shopping': '', 'https://example.com/': ''
  }))

test('sends a Secure cookie only over HTTPS, and also over HTTP to this computer', async () => {
  await expectSent('https://example.com/', ['a=1; Secure'], {'https://example.com/': 'a=1', 'http://example.com/': ''})
  await expectSent('http://example.com/', ['a=1; Secure'], {'https://example.com/': '', 'http://example.com/': ''})
  for (const origin of ['http://localhost:81/', 'http://127.0.0.1:81/', 'http://api.localhost/']) {
    await expectSent(origin, ['a=1; Secure'], {[origin]: 'a=1'})
  }
})

test('applies the __Host- and __Secure- name prefixes', async () => {
  const {jar} = emptyJars()
  await receive(jar, 'https://example.com/', '__Host-a=1; Secure; Path=/', '__Host-b=1; Secure; Path=/; Domain=example.com',
    '__Host-c=1; Path=/', '__Host-d=1; Secure; Path=/x', '__Secure-e=1; Secure', '__Secure-f=1')
  const saved = await jar.list()
  assert.deepEqual(saved.map(({name}) => name), ['__Host-a', '__Secure-e'])
})

test('uses Max-Age before Expires, and counts it from the response', async (context) => {
  const {jar, storage} = emptyJars()
  context.mock.timers.enable({apis: ['Date'], now: Date.parse('2030-01-01T00:00:00Z')})
  await receive(jar, 'https://example.com/', 'a=1; Max-Age=60; Expires=Tue, 01 Jan 2019 00:00:00 GMT',
    'b=2; Expires=Tue, 01 Jan 2030 00:00:30 GMT', 'c=3; Expires=Tue, 01 Jan 2019 00:00:00 GMT', 'd=4', 'e=5; Expires=never')
  assert.equal(await sortedSentTo(jar, 'https://example.com/'), 'a=1; b=2; d=4; e=5')
  context.mock.timers.tick(31_000)
  assert.equal(await sortedSentTo(jar, 'https://example.com/'), 'a=1; d=4; e=5')
  await receive(jar, 'https://example.com/', 'x=1')
  context.mock.timers.tick(30_000)
  assert.equal(await sortedSentTo(jar, 'https://example.com/'), 'd=4; e=5; x=1')
  await receive(jar, 'https://example.com/', 'd=gone; Max-Age=0', 'e=gone; Max-Age=-5')
  assert.equal(await sortedSentTo(jar, 'https://example.com/'), 'x=1')
  assert.deepEqual(storage.values.get(COOKIE_KEYS.normal), [])
})

test('limits a long life to 400 days', async () => {
  const {jar} = emptyJars()
  await receive(jar, 'https://example.com/', 'a=1; Max-Age=99999999999999999999')
  const [{expiresAt}] = await jar.list()
  const days = (expiresAt - Date.now()) / 86_400_000
  assert.ok(days > 399 && days <= 400, String(days))
})

test('replaces a cookie with the same name, domain, and path, and keeps the others', async () => {
  const {jar, storage} = emptyJars()
  await receive(jar, 'https://example.com/', 'a=old', 'a=path; Path=/x', 'A=case')
  await receive(jar, 'https://example.com/', 'a=new; Max-Age=60')
  assert.equal(await sortedSentTo(jar, 'https://example.com/x'), 'A=case; a=new; a=path')
  assert.equal(storage.values.get(COOKIE_KEYS.normal).length, 1)
  assert.equal(storage.sessionValues.get(COOKIE_KEYS.normal).length, 2)
})

test('keeps unusual values and ignores invalid lines', async () => {
  const {jar} = emptyJars()
  await receive(jar, 'https://example.com/', 'token=a=b==', 'empty=', 'quoted="x y"', 'nameless', '', ';', '=', '; Path=/',
    'control=a\u0001b', 'last=1')
  assert.equal(await sentTo(jar, 'https://example.com/'), 'token=a=b==; empty=; quoted="x y"; nameless; last=1')
})

test('keeps cookies without an expiry date out of local storage, and every private cookie', async () => {
  const {jars, storage} = emptyJars()
  await receive(jars.normal, 'https://example.com/', 'session=secret-1', 'kept=2; Max-Age=60')
  await receive(jars.private, 'https://example.com/', 'session=private-1', 'kept=private-2; Max-Age=60')
  const local = JSON.stringify([...storage.values])
  assert.match(local, /"kept"/)
  assert.doesNotMatch(local, /secret-1|private/)
  assert.equal(await sentTo(jars.normal, 'https://example.com/'), 'session=secret-1; kept=2')
  assert.equal(await sentTo(jars.private, 'https://example.com/'), 'session=private-1; kept=private-2')
  storage.sessionValues.clear()
  assert.equal(await sentTo(createCookieJars().normal, 'https://example.com/'), 'kept=2')
  assert.equal(await sentTo(createCookieJars().private, 'https://example.com/'), '')
})

test('keeps the cookies of two responses that arrive at the same time', async () => {
  const {jar} = emptyJars()
  const names = Array.from({length: 20}, (_, index) => `c${index}`)
  await Promise.all(names.map((name) => receive(jar, 'https://example.com/', `${name}=1`)))
  const saved = await jar.list()
  assert.deepEqual(saved.map(({name}) => name).sort(), names.sort())
})

test('continues after a storage failure, and saves nothing after an abort', async () => {
  const {jar, storage} = emptyJars()
  storage.failNextWrite = true
  await assert.rejects(receive(jar, 'https://example.com/', 'a=1'), /Storage full/)
  await jar.saveResponseCookies(new URL('https://example.com/'), ['b=2'], AbortSignal.abort())
  await receive(jar, 'https://example.com/', 'c=3')
  assert.equal(await sentTo(jar, 'https://example.com/'), 'c=3')
})

test('deletes one cookie or all cookies, also when the stored data is damaged', async () => {
  const {jar, storage} = emptyJars()
  await receive(jar, 'https://example.com/', 'a=1', 'a=2; Path=/x; Max-Age=60', 'b=3; HttpOnly; Secure')
  await jar.delete({domain: 'example.com', path: '/x', name: 'a'})
  assert.deepEqual(await jar.list(), [
    {name: 'a', value: '1', domain: 'example.com', path: '/', isHostOnly: true, isSecure: false, isHttpOnly: false},
    {name: 'b', value: '3', domain: 'example.com', path: '/', isHostOnly: true, isSecure: true, isHttpOnly: true}
  ])
  storage.values.set(COOKIE_KEYS.normal, 7)
  await assert.rejects(jar.list())
  await jar.clear()
  assert.deepEqual(await jar.list(), [])
})

test('joins typed and saved cookies, and the typed value wins for the same name', () => {
  const saved = [{name: 'sid', text: 'sid=saved'}, {name: 'theme', text: 'theme=dark'}, {name: '', text: 'bare'}]
  /** Return the Cookie values after the saved cookies are added. */
  function cookies(...headers) {
    return withSavedCookies(headers, saved).filter(([name]) => name.toLowerCase() === 'cookie').map(([, value]) => value)
  }
  assert.deepEqual(cookies(), ['sid=saved; theme=dark; bare'])
  assert.deepEqual(cookies(['cookie', 'sid=typed; x=1']), ['sid=typed; x=1; theme=dark; bare'])
  assert.deepEqual(cookies(['Cookie', 'x=1'], ['Accept', '*/*'], ['Cookie', 'theme=a=b']), ['x=1; theme=a=b; sid=saved; bare'])
  assert.deepEqual(cookies(['Cookie', 'SID=other']), ['SID=other; sid=saved; theme=dark; bare'])
  assert.deepEqual(cookies(['Cookie', ' ']), ['sid=saved; theme=dark; bare'])
  assert.deepEqual(cookies(['Cookie', 'sid=a; theme=b; c']), ['sid=a; theme=b; c'])
})
