/** Exercise the Postman, environment and HTTP boundaries without a browser. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {exportPostmanCollection, importPostmanCollection} from '../src/collections/postman-converter.ts'
import {resolveEditor} from '../src/env/env.ts'
import {buildRequest} from '../src/requests/request.ts'

/** Import a single form with optional response examples and request notes. */
function fixture(mode, entries, response = [], description = 'Notes') {
  const schema = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
  const body = {mode, [mode]: entries}
  const request = {method: 'POST', url: 'https://example.test/', body, description}
  const item = [{name: 'Test', request, response}]
  const variable = [{key: 'token', value: 'x+y & z'}]
  const source = JSON.stringify({info: {schema, name: 'Forms'}, item, variable})
  const {collection, warnings} = importPostmanCollection(source)
  assert.deepEqual(warnings, [])
  return collection
}

/** Feed imported editor values through the normal request builder. */
function build(collection, overrides = {}) {
  const {editor} = collection.requests[0]
  return buildRequest({...editor, authorization: {type: 'none'}, ...overrides}).init
}

/** Return the editor recovered from a fresh Postman export. */
function reopen(collection) {
  const {json} = exportPostmanCollection(collection)
  const result = importPostmanCollection(json)
  assert.deepEqual(result.warnings, [])
  return result.collection.requests[0].editor
}

for (const [key, value, expected] of [
  ['empty', '', 'empty='],
  ['a b', 'c d', 'a+b=c+d'],
  ['a=b', '+&%', 'a%3Db=%2B%26%25'],
  ['π', '🌏', '%CF%80=%F0%9F%8C%8F'],
  ['encoded', '%20', 'encoded=%2520'],
  ['lines', 'a\nb', 'lines=a%0Ab'],
  ['a', '  b ', 'a=++b+'],
  ['punctuation', '~!*', 'punctuation=%7E%21*']
]) {
  test(`URL encoding preserves the value for ${key}`, () => {
    const collection = fixture('urlencoded', [{key, value}])
    const init = build(collection)
    assert.equal(init.body, expected)
    const decoded = new URLSearchParams(init.body)
    assert.equal(decoded.get(key), value)
  })
}

for (const mode of ['urlencoded', 'formdata']) {
  test(`${mode} resolves enabled keys and values once and skips disabled and inactive values`, () => {
    const collection = fixture(mode, [
      {key: '{{token}}', value: '{{token}}', description: '{{ignored}}'},
      {key: 'off', value: '{{missing}}', disabled: true}
    ])
    const {editor} = collection.requests[0]
    editor.body = '{{inactive}}'
    const result = resolveEditor([collection.env], 'imported', editor)
    assert.equal(result.missing, undefined)
    const init = build(collection, result.editor)
    const data = mode === 'formdata' ? init.body : new URLSearchParams(init.body)
    assert.deepEqual([...data], [['x+y & z', 'x+y & z']])
    assert.equal(editor.fields[0].value, '{{token}}')
  })

  test(`${mode} reports unresolved field references in order`, () => {
    const collection = fixture(mode, [{key: '{{key}}', value: '{{value}}'}])
    const {editor} = collection.requests[0]
    const result = resolveEditor([], null, editor)
    assert.deepEqual(result.missing, ['key', 'value'])
  })

  test(`${mode} keeps blank, disabled and repeated rows with notes across export`, () => {
    const collection = fixture(mode, [
      {key: 'q', value: '', description: {content: 'First'}},
      {key: 'q', disabled: true, value: 'off'},
      {key: 'q', value: 'last', description: 'Last'}
    ])
    const restored = reopen(collection)
    assert.deepEqual(restored.fields, collection.requests[0].editor.fields)
    const init = build(collection)
    const data = mode === 'formdata' ? init.body : new URLSearchParams(init.body)
    assert.deepEqual(data.getAll('q'), ['', 'last'])
  })

  for (const method of ['HEAD', 'GET']) {
    test(`${method} skips ${mode} fields and file validation`, () => {
      const collection = fixture(mode, [{key: 'key', type: 'file'}])
      const init = build(collection, {method})
      assert.equal(init.body, undefined)
      assert.equal(init.headers.has('content-type'), false)
    })
  }

  test(`${mode} handles a manually supplied content type`, () => {
    const collection = fixture(mode, [{key: 'q', value: 'x'}])
    const headers = [{enabled: true, key: 'content-type', value: 'custom/type'}]
    const init = build(collection, {headers})
    const expected = mode === 'formdata' ? null : 'custom/type'
    assert.equal(init.headers.get('content-type'), expected)
  })
}

for (const [src, expected] of [
  [null, []], ['', []], ['/tmp/image.png', ['image.png']],
  ['C:\\private\\猫.txt', ['猫.txt']], [['/a/x', '/b/x'], ['x', 'x']]
]) {
  test(`only names survive file import and export for ${JSON.stringify(src)}`, () => {
    const collection = fixture('formdata', [{type: 'file', key: 'file', src}])
    const restored = reopen(collection)
    assert.deepEqual(restored.fields[0].fileNames, expected)
    assert.throws(() => build(collection), /Select files/)
  })
}

test('rejects a missing second upload even when the first field has a file', () => {
  const collection = fixture('formdata', [{key: 'a', type: 'file'}, {key: 'b', type: 'file'}])
  const uploads = [[new File([], 'empty')]]
  assert.throws(() => build(collection, {uploads}), /“b”/)
})

test('exports only the active raw body while retaining inactive form fields locally', () => {
  const collection = fixture('formdata', [{key: 'private', value: 'hidden'}])
  const {editor} = collection.requests[0]
  editor.bodyType = 'text'
  editor.body = 'public'
  const {json} = exportPostmanCollection(collection)
  assert.doesNotMatch(json, /hidden/)
  assert.equal(editor.fields[0].value, 'hidden')
})

test('preserves duplicate example names, headers, body whitespace, status and metadata', () => {
  const header = [{key: 'X', value: '1'}, {key: 'X', value: '2'}]
  const examples = [
    {name: 'Same', code: 201, status: 'Created', header, body: '  {"a":1}\n', responseTime: 43},
    {name: 'Same', code: 204, status: 'No Content', body: null}
  ]
  const collection = fixture('urlencoded', [], examples, {content: '**hello**\n🌏'})
  const restored = reopen(collection)
  assert.deepEqual(restored.examples, examples)
  assert.equal(restored.description, '**hello**\n🌏')
})

test('example original requests retain upload names without leaking local paths', () => {
  const formdata = [{key: 'file', type: 'file', src: '/private/customer/document.pdf'}]
  const originalRequest = {body: {mode: 'formdata', formdata}}
  const collection = fixture('formdata', formdata, [{name: 'Sample', originalRequest}])
  const restored = reopen(collection)
  const file = restored.examples[0].originalRequest.body.formdata[0]
  assert.equal(file.src, 'document.pdf')
  assert.doesNotMatch(JSON.stringify(collection), /private/)
})
