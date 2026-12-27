/** Unit tests for the colored parts of JSON text. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {isJsonText, jsonTokens} from '../src/shared/json-highlight.ts'

/** Return each colored part as its kind and its text. */
function parts(text) {
  return jsonTokens(text).map(({start, end, kind}) => [kind, text.slice(start, end)])
}

test('separates keys, strings, numbers, and literals', () => {
  assert.deepEqual(parts('{"a" : "b: 1", "n": [-1.5e3, true, null]}'), [
    ['key', '"a"'], ['string', '"b: 1"'], ['key', '"n"'], ['number', '-1.5e3'], ['literal', 'true'], ['literal', 'null']
  ])
})

test('keeps escaped quotes and backslashes inside a string', () => {
  assert.deepEqual(parts(String.raw`["a \" b", "c\\", 2]`), [
    ['string', String.raw`"a \" b"`], ['string', String.raw`"c\\"`], ['number', '2']
  ])
})

test('ends an unfinished string at its line and colors the next line', () => {
  assert.deepEqual(parts('{\n  "name": "Ada\n  "age": 36'), [
    ['key', '"name"'], ['string', '"Ada'], ['key', '"age"'], ['number', '36']
  ])
})

test('marks variable references outside strings', () => {
  assert.deepEqual(parts('{"id": {{user id}}, "name": "{{name}}"}'), [
    ['key', '"id"'], ['variable', '{{user id}}'], ['key', '"name"'], ['string', '"{{name}}"']
  ])
})

test('reads a long string without a stack overflow', () => {
  const text = JSON.stringify('\\"x'.repeat(500_000))
  assert.deepEqual(jsonTokens(text), [{start: 0, end: text.length, kind: 'string'}])
})

test('recognizes JSON by its content, or by its type when the body is cut off', () => {
  assert.equal(isJsonText(' {"a": 1}'), true)
  assert.equal(isJsonText('{"a": '), false)
  assert.equal(isJsonText('{"a": ', 'application/json; charset=utf-8'), true)
  assert.equal(isJsonText('{"a": ', 'application/problem+json'), true)
  assert.equal(isJsonText('Status 200', 'text/plain'), false)
  assert.equal(isJsonText(''), false)
})
