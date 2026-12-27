/** Unit tests for the search in the collections dialog. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {containerIds, searchCollections} from '../src/collections/collection-search.ts'

/** Build a saved request with only the values that the search reads. */
function request(id, name, url = '') {
  return {id, editor: {name, url}}
}

const collections = [
  {id: 'users', name: 'Users API', requests: [
    {id: 'admin', name: 'Admin', requests: [
      request('create', 'Create admin', 'https://example.test/admins'),
      {id: 'audit', name: 'Audit logs', requests: [request('logs', 'List entries', 'https://example.test/audit')]}
    ]},
    request('list', 'List users')
  ]},
  {id: 'orders', name: 'Orders', requests: [request('order', 'Get order')]}
]

/** Return the search result as sorted lists. */
function search(text) {
  const {visible, expanded} = searchCollections(collections, text)
  return {visible: [...visible].sort(), expanded: [...expanded].sort()}
}

test('shows a matching request with the containers around it', () => {
  assert.deepEqual(search('  CREATE '), {visible: ['admin', 'create', 'users'], expanded: ['admin', 'users']})
})

test('finds a request by its URL', () => {
  assert.deepEqual(search('/admins'), {visible: ['admin', 'create', 'users'], expanded: ['admin', 'users']})
})

test('keeps the full content of a matching container, and leaves the container closed', () => {
  assert.deepEqual(search('orders'), {visible: ['order', 'orders'], expanded: []})
})

test('returns nothing when no item matches', () => {
  assert.deepEqual(search('missing'), {visible: [], expanded: []})
})

test('lists a container with every folder inside it', () => {
  assert.deepEqual(containerIds(collections[0]), ['users', 'admin', 'audit'])
})
