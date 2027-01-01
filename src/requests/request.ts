/** Build HTTP requests from the request editor values. */
import type {ProtocolOptions} from './protocol-settings'
import {queryParameter} from './editor-url.ts'
import type {RequestAuthorization, RequestDraft} from './request-types'

/** Encode Basic credentials as UTF-8 bytes before converting them to Base64. */
function encodeBasicCredentials(username: string, password: string): string {
  if (username.includes(':')) {
    throw new Error('A Basic auth username cannot contain a colon.')
  }
  const bytes = new TextEncoder().encode(`${username}:${password}`)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/** Return true when a query parameter, such as key=value, has this key after decoding. */
function hasQueryKey(parameter: string, key: string): boolean {
  return new URLSearchParams(parameter).has(key)
}

/**
 * Set an API key in the query. It replaces the first parameter with the same key and removes the others.
 * The key and value are encoded completely, so the server reads exactly the entered text.
 */
function setApiKeyParameter(query: string[], key: string, value: string): void {
  const encoded = new URLSearchParams([[key, value]]).toString()
  const index = query.findIndex((parameter) => hasQueryKey(parameter, key))
  const others = query.filter((parameter) => !hasQueryKey(parameter, key))
  const position = index === -1 ? others.length : index
  others.splice(position, 0, encoded)
  query.splice(0, query.length, ...others)
}

/** Apply the selected authorization after manual headers and query parameters. */
function applyAuthorization(
  authorization: RequestAuthorization,
  query: string[],
  headers: Headers
): void {
  switch (authorization.type) {
    case 'none':
      return
    case 'bearer': {
      const token = authorization.token.trim()
      if (token) headers.set('Authorization', `Bearer ${token}`)
      return
    }
    case 'basic': {
      const credentials = encodeBasicCredentials(authorization.username, authorization.password)
      headers.set('Authorization', `Basic ${credentials}`)
      return
    }
    case 'api-key': {
      const key = authorization.key.trim()
      if (!key) throw new Error('Enter a key name in the Authorization tab.')
      if (authorization.location === 'query') {
        setApiKeyParameter(query, key, authorization.value)
      } else {
        headers.set(key, authorization.value)
      }
      return
    }
    case 'custom': {
      const value = authorization.value.trim()
      if (value) headers.set('Authorization', value)
    }
  }
}

/** Validate an HTTP URL without allowing credentials in the address. */
export function parseRequestUrl(address: string): URL {
  const url = new URL(address.trim())
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Use an http:// or https:// URL.')
  }
  if (url.username || url.password) {
    throw new Error('Remove credentials from the URL. Use the Authorization tab.')
  }
  return url
}

/** Return true when the settings of the request turn off the automatic Content-Type header. */
export function isContentTypeOff(protocol: ProtocolOptions | undefined): boolean {
  return protocol?.disabledHeaders?.includes('content-type') ?? false
}

/** Build form data in row order and require fresh file selections before sending. */
function formBody(draft: RequestDraft, headers: Headers): FormData | string {
  const multipart = draft.bodyType === 'formdata'
  const form = new FormData()
  const encoded = new URLSearchParams()
  const fields = draft.fields ?? []
  for (const [index, row] of fields.entries()) {
    if (!row.enabled || !row.key.trim()) continue
    if (!multipart) encoded.append(row.key, row.value)
    else if (!row.fileNames) form.append(row.key, row.value)
    else {
      const files = draft.uploads?.[index]
      if (!files?.length) throw new Error(`Select files for “${row.key}” before sending.`)
      for (const file of files) form.append(row.key, file)
    }
  }
  const isTypeOff = isContentTypeOff(draft.protocol)
  if (multipart) {
    if (!isTypeOff) headers.delete('Content-Type')
    return form
  }
  if (!isTypeOff && !headers.has('Content-Type')) headers.set('Content-Type', 'application/x-www-form-urlencoded')
  return encoded.toString()
}

/**
 * Build a fetch request from enabled rows without changing the editor values.
 * Protocol settings can turn off the default Content-Type.
 */
export function buildRequest(draft: RequestDraft): {url: URL; init: RequestInit} {
  const url = parseRequestUrl(draft.url)
  url.hash = ''
  const query: string[] = []
  for (const entry of draft.params) {
    if (entry.enabled && entry.key.trim()) {
      query.push(queryParameter(entry.key, entry.value))
    }
  }

  const headers = new Headers()
  for (const entry of draft.headers) {
    if (entry.enabled && entry.key.trim()) {
      headers.append(entry.key.trim(), entry.value)
    }
  }
  applyAuthorization(draft.authorization, query, headers)
  url.search = query.length ? `?${query.join('&')}` : ''

  const init: RequestInit = {method: draft.method, headers, credentials: 'omit'}
  const allowsBody = draft.method !== 'GET' && draft.method !== 'HEAD'
  const form = draft.bodyType === 'urlencoded' || draft.bodyType === 'formdata'
  if (allowsBody && form) {
    init.body = formBody(draft, headers)
  } else if (allowsBody && draft.body) {
    if (draft.bodyType === 'json') JSON.parse(draft.body)
    if (!isContentTypeOff(draft.protocol) && !headers.has('Content-Type')) {
      const contentType = draft.bodyType === 'json' ? 'application/json' : 'text/plain'
      headers.set('Content-Type', contentType)
    }
    init.body = draft.body
  }
  return {url, init}
}
