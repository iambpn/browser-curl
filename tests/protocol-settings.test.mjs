/** Unit tests for protocol settings: import, export, inheritance, sent options, URL text, and the Request tab. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import postman from 'postman-collection'
import {inheritedProtocolLevels} from '../src/collections/collection-store.ts'
import {exportPostmanCollection, importPostmanCollection} from '../src/collections/postman-converter.ts'
import {resolveEditor} from '../src/env/env.ts'
import {editorQueryParameter, readEditorQuery, withQueryText} from '../src/requests/editor-url.ts'
import {
  protocolSettingsText, readProtocolOptions, resolveProtocolSettings, unappliedSettings
} from '../src/requests/protocol-settings.ts'
import {formatRequestLog} from '../src/requests/request-log.ts'
import {buildRequest} from '../src/requests/request.ts'

const schema = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'

/** Every documented setting, an unknown nested one, and values that BrowserCurl cannot use. */
const everySetting = {
  strictSSL: false, followRedirects: false, maxRedirects: 3, disableCookies: true, disableBodyPruning: true,
  disableUrlEncoding: true, disabledSystemHeaders: {'accept-encoding': true, 'content-length': true, host: false},
  insecureHTTPParser: true, followOriginalHttpMethod: true, followAuthorizationHeader: true, protocolVersion: 'http2',
  removeRefererHeaderOnRedirect: true, tlsPreferServerCiphers: true, tlsDisabledProtocols: ['TLSv1'],
  tlsCipherSelection: ['ECDHE'], futureSetting: {nested: [1, null, {deep: ''}]}
}

/** Build a collection file with settings on the collection, a folder, and a request. */
function collectionFile(collection, folder, request, url = 'https://example.com/') {
  return {
    info: {name: 'API', schema}, protocolProfileBehavior: collection,
    item: [{
      name: 'Folder', protocolProfileBehavior: folder,
      item: [{name: 'Request', protocolProfileBehavior: request, request: {method: 'GET', url}}]
    }]
  }
}

/** Import file data and return the collection and its warnings. */
function importFile(source) {
  return importPostmanCollection(JSON.stringify(source))
}

/** Export a collection and parse the file. */
function exportFile(collection) {
  return JSON.parse(exportPostmanCollection(collection).json)
}

/** Keep unknown, nested, empty, and unusable values unchanged on every level. */
function roundTrip() {
  const folderSettings = {maxRedirects: 'many', followRedirects: null, custom: false}
  const source = collectionFile({}, folderSettings, everySetting)
  const {collection} = importFile(source)
  assert.deepEqual(collection.requests[0].requests[0].editor.protocolSettings, everySetting)
  const result = exportFile(collection)
  assert.deepEqual(result.protocolProfileBehavior, {})
  assert.deepEqual(result.item[0].protocolProfileBehavior, folderSettings)
  assert.deepEqual(result.item[0].item[0].protocolProfileBehavior, everySetting)
  const without = exportFile(importFile(collectionFile()).collection)
  assert.equal(JSON.stringify(without).includes('protocolProfileBehavior'), false)
}
test('keeps every protocol setting on the collection, folders, and requests through import and export', roundTrip)

/** Keep disableCookies as true, false, or missing, and turn the cookies off only for true. */
function cookieSetting() {
  for (const settings of [{disableCookies: true}, {disableCookies: false}, undefined]) {
    const {collection, warnings} = importFile(collectionFile(undefined, undefined, settings))
    const exported = exportFile(collection).item[0].item[0]
    assert.deepEqual(exported.protocolProfileBehavior, settings)
    assert.deepEqual(warnings, [])
    const options = readProtocolOptions(settings ?? {})
    assert.equal(options?.disableCookies, settings?.disableCookies || undefined)
  }
}
test('keeps disableCookies through import and export for true, false, and a missing value', cookieSetting)

/** Name only the settings that have no effect, with every place that holds them. */
function importWarnings() {
  const {warnings} = importFile(collectionFile({strictSSL: true, followRedirects: false}, {strictSSL: false}, everySetting))
  const names = warnings.map((warning) => warning.match(/^The protocol setting (\S+) is kept/)?.[1])
  assert.deepEqual(names, [
    'strictSSL', 'disableBodyPruning', 'disableUrlEncoding', 'disabledSystemHeaders.content-length', 'insecureHTTPParser',
    'protocolVersion', 'tlsPreferServerCiphers', 'tlsDisabledProtocols', 'tlsCipherSelection', 'futureSetting'
  ])
  assert.equal(
    warnings[0],
    'The protocol setting strictSSL is kept for export but not applied for: API, API / Folder, API / Folder / Request.'
  )
  assert.deepEqual(importFile(collectionFile({}, {}, {followRedirects: false, maxRedirects: 0})).warnings, [])
  const {warnings: invalid} = importFile(collectionFile([], undefined, undefined))
  assert.match(invalid[0], /not a JSON object were dropped for: API/)
}
test('warns only about protocol settings that are kept but not applied', importWarnings)

/** Resolve inherited settings the same way as Postman's own collection library. */
function postmanInheritance() {
  const source = collectionFile(
    {followRedirects: false, maxRedirects: 2, disabledSystemHeaders: {accept: true}},
    {maxRedirects: 5, followAuthorizationHeader: true},
    {followRedirects: true, disabledSystemHeaders: {'user-agent': true}}
  )
  const [folder] = importFile(source).collection.requests
  const collection = {...importFile(source).collection, id: 'c', requests: [{...folder, id: 'f', requests: [{...folder.requests[0], id: 'r'}]}]}
  const levels = inheritedProtocolLevels(collection, 'r')
  assert.deepEqual(levels.map(({name}) => name), ['Folder', 'API'])
  const resolved = resolveProtocolSettings(folder.requests[0].editor.protocolSettings, levels)
  const [sdkFolder] = new postman.Collection(source).items.all()
  const [item] = sdkFolder.items.all()
  assert.deepEqual(resolved, item.getProtocolProfileBehaviorResolved())
  assert.deepEqual(inheritedProtocolLevels(collection, 'f').map(({name}) => name), ['Folder', 'API'])
  assert.deepEqual(inheritedProtocolLevels(collection, 'c').map(({name}) => name), ['API'])
  assert.deepEqual(inheritedProtocolLevels(collection, 'missing'), [])
}
test('resolves folder and collection settings like the Postman SDK', postmanInheritance)

/** Return no options for a default request, so its send path does not change. */
function sentOptions() {
  assert.equal(readProtocolOptions({}), undefined)
  const defaults = {followRedirects: true, followOriginalHttpMethod: false, strictSSL: false}
  assert.equal(readProtocolOptions(defaults), undefined)
  for (const maxRedirects of [-1, 1.5, '3', null, 1e300]) assert.equal(readProtocolOptions({maxRedirects}), undefined)
  assert.equal(readProtocolOptions({disabledSystemHeaders: {accept: false, 'bad name': true, host: true}}), undefined)
  assert.deepEqual(readProtocolOptions(everySetting), {
    followRedirects: false, maxRedirects: 3, followOriginalHttpMethod: true, followAuthorizationHeader: true,
    removeRefererHeaderOnRedirect: true, disableCookies: true, disabledHeaders: ['accept-encoding']
  })
  const [invalid] = unappliedSettings({followRedirects: 'no'})
  assert.equal(invalid.reason, 'The value is not valid.')
  for (const disableUrlEncoding of [true, false]) {
    const [encoding] = unappliedSettings({disableUrlEncoding})
    assert.match(encoding.reason, /^The browser always encodes spaces/)
    assert.equal(readProtocolOptions({disableUrlEncoding}), undefined)
  }
}
test('sends only valid settings that change the default behavior', sentOptions)

/** Use the nearest valid value, so that an invalid one does not hide the value that the request inherits. */
function invalidValues() {
  const levels = [
    {name: 'Folder', settings: {followRedirects: null, maxRedirects: 3, disabledSystemHeaders: 'accept'}},
    {name: 'API', settings: {followRedirects: false, maxRedirects: 9, disabledSystemHeaders: {accept: true}, custom: 1}}
  ]
  const own = {followRedirects: 'no', maxRedirects: -1, custom: null}
  assert.deepEqual(resolveProtocolSettings(own, levels), {
    followRedirects: false, maxRedirects: 3, disabledSystemHeaders: {accept: true}, custom: null
  })
}
test('ignores invalid values, so the inherited value applies', invalidValues)

/** Compare settings by value, because extension storage sorts the keys of saved objects. */
function comparison() {
  assert.equal(protocolSettingsText({b: {d: 1, c: 2}, a: [2, 1]}), protocolSettingsText({a: [2, 1], b: {c: 2, d: 1}}))
  assert.equal(protocolSettingsText(undefined), protocolSettingsText({}))
  assert.notEqual(protocolSettingsText({a: [2, 1]}), protocolSettingsText({a: [1, 2]}))
}
test('compares settings without depending on key order', comparison)

/** Create a draft with one parameter list and optional overrides. */
function draft(overrides) {
  return {
    method: 'GET', url: 'https://example.com/api?old=1', params: [], headers: [], body: '', bodyType: 'json',
    authorization: {type: 'none'}, ...overrides
  }
}

/** Send text as entered, and encode only the characters that would change the query around it. */
function queryText() {
  const params = [
    {enabled: true, key: 'q', value: '{x}|[1],a:b/@+%2F'},
    {enabled: false, key: 'off', value: '1'},
    {enabled: true, key: 'a=b', value: 'c=d&e#100%'},
    {enabled: true, key: 's', value: ' a b"é\n '},
    {enabled: true, key: '?t', value: 'end  '}
  ]
  const {url} = buildRequest(draft({params}))
  assert.equal(url.search, '?q={x}|[1],a:b/@+%2F&a%3Db=c=d%26e%23100%&s=%20a%20b%22%C3%A9%0A%20&?t=end%20%20')
  assert.equal(buildRequest(draft({})).url.href, 'https://example.com/api')
}
test('sends query text as entered and encodes only separators', queryText)

/** Keep typed text and variable names in editor rows, and give the same rows after writing and reading the URL. */
function editorText() {
  const search = '?a=%2F+b&{{x&y=z}}={{p=q}}=1&flag'
  assert.deepEqual(readEditorQuery(search), [['a', '%2F+b'], ['{{x&y=z}}', '{{p=q}}=1'], ['flag', '']])
  assert.equal(editorQueryParameter({key: 'k=1', value: 'a#b{{c#d}}+%2F&\t '}), 'k%3D1=a%23b{{c#d}}+%2F%26%09%20')
  const env = {baseNames: ['url'], forks: [{id: '1', name: 'local', variables: [{name: 'url', value: 'https://a.test/?q=%2F+b'}]}]}
  const editor = {...draft({url: '{{url}}'}), authType: 'none', authValues: {}}
  assert.equal(resolveEditor([env], 'local', editor).editor.params[0].value, '%2F+b')
}
test('reads and writes query text without decoding it', editorText)

/** Give rows from version 1.2.1, which hold decoded text, the text of their URL. Keep rows that already match it. */
function savedRows() {
  const url = '{{base}}/x?a=%2F+b&a=a%2Bb&p=100%25&ref=a%26b+{{ id&x }}&t={x}&n=a%26b&s=a b#end'
  const params = [
    {enabled: true, key: 'a', value: 'a+b', description: 'second'},
    {enabled: true, key: 'a', value: '/ b'},
    {enabled: false, key: 'p', value: '100%'},
    {enabled: true, key: 'p', value: '100%'},
    {enabled: true, key: 'ref', value: 'a&b {{ id&x }}'},
    {enabled: true, key: 't', value: '{x}'},
    {enabled: true, key: 'n', value: 'a&b'},
    {enabled: true, key: 's', value: 'a b'},
    {enabled: true, key: 'missing', value: '1+1'}
  ]
  const editor = {url, params}
  const before = structuredClone(editor)
  const restored = withQueryText(editor)
  assert.deepEqual(restored.params.map(({value}) => value), [
    'a%2Bb', '%2F+b', '100%', '100%25', 'a%26b+{{ id&x }}', '{x}', 'a&b', 'a b', '1+1'
  ])
  assert.equal(restored.params[0].description, 'second')
  assert.deepEqual(editor, before)
  assert.deepEqual(withQueryText(restored), restored)
}
test('restores the query text of saved requests with decoded rows', savedRows)

/** Keep the file's query text in both directions, with and without the setting that BrowserCurl does not apply. */
function importedText() {
  const url = {raw: 'https://example.com/?q=%2F+{x}&s=user+name', query: [{key: 'q', value: '%2F+{x}'}, {key: 's', value: 'user+name'}]}
  for (const settings of [undefined, {disableUrlEncoding: true}, {disableUrlEncoding: false}]) {
    const {collection} = importFile(collectionFile(settings, undefined, undefined, url))
    const {editor} = collection.requests[0].requests[0]
    assert.deepEqual(editor.params.map(({value}) => value), ['%2F+{x}', 'user+name'])
    const exportedUrl = exportFile(collection).item[0].item[0].request.url
    assert.equal(exportedUrl.raw, url.raw)
    assert.deepEqual(exportedUrl.query.map(({value}) => value), ['%2F+{x}', 'user+name'])
  }
}
test('imports and exports query text unchanged', importedText)

/** Leave out the default Content-Type for every body format, but keep one that the user entered. */
function contentTypeOff() {
  const protocol = {disabledHeaders: ['content-type']}
  const typed = [{enabled: true, key: 'Content-Type', value: 'text/custom'}]
  for (const bodyType of ['json', 'text', 'urlencoded', 'formdata']) {
    const post = draft({method: 'POST', body: '{}', bodyType, fields: [], protocol})
    assert.equal(buildRequest(post).init.headers.has('content-type'), false, bodyType)
    assert.equal(buildRequest({...post, headers: typed}).init.headers.get('content-type'), 'text/custom', bodyType)
  }
}
test('adds no default Content-Type when the request turns that header off', contentTypeOff)

/** Do not show the browser's User-Agent for a request that turns the header off. */
function requestLogWithoutUserAgent() {
  const request = {method: 'GET', url: 'https://example.com/', headers: [], protocol: {disabledHeaders: ['user-agent']}}
  assert.equal(formatRequestLog(request, 'TestBrowser/1'), 'GET https://example.com/\n')
}
test('leaves a turned-off User-Agent out of the Request tab', requestLogWithoutUserAgent)
