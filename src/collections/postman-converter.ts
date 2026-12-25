/** Convert Postman files as plain data. Local storage and downloads belong to the caller. */
import type {EditorState} from '../history/request-state'
import type {RequestEntry} from '../requests/request-types'
import {parse as parsePostmanUrl} from 'postman-url-encoder/parser/index.js'
import {addBaseName, createEnv, createFork, setForkValue} from '../env/env.ts'
import type {LevelEnv} from '../env/env'
import {literalEditorParameter} from '../requests/editor-url.ts'
import {isSettingsObject, readProtocolOptions, unappliedSettings} from '../requests/protocol-settings.ts'
import type {ProtocolSettings} from '../requests/protocol-settings'

export interface ImportedRequest {editor: EditorState; env?: LevelEnv}
/** An ordered group of Postman items with optional notes. */
export interface ImportedFolder {
  description?: string
  name: string
  requests: ImportedItem[]
  env?: LevelEnv
  /** Protocol settings by Postman name. Requests inside the folder inherit them. */
  protocolSettings?: ProtocolSettings
}
export type ImportedItem = ImportedRequest | ImportedFolder
export interface ImportedCollection extends ImportedFolder {
  postmanId?: string
  chosenEnv?: string | null
}

/** Export one collection. Keep a newly generated Postman ID on the input for the caller to persist. */
export function exportPostmanCollection(collection: ImportedCollection): {json: string; fileName: string} {
  collection.postmanId ||= crypto.randomUUID()
  const variables = (env?: LevelEnv): ObjectValue => env?.baseNames.length
    ? {variable: env.baseNames.map((key) => ({key, value: ''}))} : {}
  /**
   * Export folders recursively and include the examples attached to each request.
   * inherited holds the protocol settings of the parents, which decide if query text is already in its sent form.
   */
  const items = (children: ImportedItem[], inherited: ProtocolSettings): ObjectValue[] => children.map((item) => {
    if ('requests' in item) {
      const settings = {...inherited, ...item.protocolSettings}
      return {
        name: item.name, description: item.description, protocolProfileBehavior: item.protocolSettings,
        ...variables(item.env), item: items(item.requests, settings)
      }
    }
    const editor = item.editor
    const isLiteralQuery = keepsQueryText({...inherited, ...editor.protocolSettings})
    const exportQueryText = isLiteralQuery ? literalEditorParameter : encodeQueryComponent
    // The editor's blank rows are placeholders; sending also ignores keys with no text.
    const query = editor.params.filter(({key}) => key.trim()).map(({enabled, key, value, description}) => ({
      description,
      key: exportQueryText(key), value: exportQueryText(value), disabled: !enabled
    }))
    const header = editor.headers
      .filter(({key}) => editor.authType !== 'custom' || key.trim().toLowerCase() !== 'authorization')
      .map(({enabled, key, value, description}) => ({description, key, value, disabled: !enabled}))
    if (editor.authType === 'custom') {
      header.push({description: undefined, key: 'Authorization', value: editor.authValues['custom-authorization'] ?? '', disabled: false})
    }
    // Query rows are authoritative, even when the URL field still has an older query string.
    // Postman's SDK uses structured components, not raw, when reading a URL object.
    // Its parser keeps variable references intact, including names containing URL delimiters.
    const url = parsePostmanUrl(editor.url)
    const hash = url.hash === undefined ? '' : `#${url.hash}`
    const queryLength = url.query === undefined ? 0 : url.query.join('&').length + 1
    const address = url.raw.slice(0, url.raw.length - hash.length - queryLength)
    const search = query.filter(({disabled}) => !disabled).map(({key, value}) => `${key}=${value}`).join('&')
    const raw = address + (search ? `?${search}` : '') + hash
    return {name: editor.name, description: editor.itemDescription, response: editor.examples,
      protocolProfileBehavior: editor.protocolSettings, ...variables(item.env), request: {
      description: editor.description,
      method: editor.method, url: {...url, raw, query,
        ...(url.auth ? {auth: {user: url.auth[0], password: url.auth[1]}} : {})}, header,
      body: exportBody(editor),
      auth: exportAuth(editor)
    }}
  })
  const output: ObjectValue = {
    info: {name: collection.name, description: collection.description, _postman_id: collection.postmanId, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
    protocolProfileBehavior: collection.protocolSettings,
    ...variables(collection.env), item: items(collection.requests, collection.protocolSettings ?? {})
  }
  const name = collection.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
  return {json: JSON.stringify(output, null, 2), fileName: `${name}.postman_collection.json`}
}

/** Return true when the resolved settings turn off URL encoding, so query rows hold the text as it is sent. */
function keepsQueryText(settings: ProtocolSettings): boolean {
  return readProtocolOptions(settings)?.disableUrlEncoding ?? false
}

/** Export raw text or ordered form fields without local file paths. */
function exportBody(editor: EditorState): ObjectValue {
  const mode = editor.bodyType
  if (mode !== 'urlencoded' && mode !== 'formdata') {
    const language = mode === 'json' ? 'json' : 'text'
    return {mode: 'raw', raw: editor.body, options: {raw: {language}}}
  }
  const fields = editor.fields ?? []
  const entries = fields.map(({key, value, enabled, description, fileNames}) => {
    const row = {key, disabled: !enabled, description}
    if (mode === 'urlencoded') return {...row, value}
    if (!fileNames) return {...row, type: 'text', value}
    const src = fileNames.length === 1 ? fileNames[0] : fileNames
    return {...row, type: 'file', src}
  })
  return {mode, [mode]: entries}
}

/** Read plain text and Postman description objects. */
function notes(value: unknown): {description?: string} {
  const content = typeof value === 'string' ? value : object(value).content
  return typeof content === 'string' ? {description: content} : {}
}

/** Remove the directory from an imported Windows or Unix upload path. */
function fileName(path: unknown): string {
  const components = text(path).split(/[\\/]/)
  return components.pop() ?? ''
}

/** Strip upload directories from the original request in a parsed Postman response. */
function importExample(entry: unknown) {
  const example = object(entry)
  const request = object(example.originalRequest)
  const body = object(request.body)
  const fields = Array.isArray(body.formdata) ? body.formdata.slice() : []
  if (body.file) fields.push(object(body.file))
  for (const field of fields) {
    const row = object(field)
    if (Array.isArray(row.src)) row.src = row.src.map(fileName)
    else if (typeof row.src === 'string') row.src = fileName(row.src)
  }
  return {...example, name: text(example.name) || 'Example'}
}

/** Keep only display names from single or multiple Postman file references. */
function formFields(value: unknown, multipart: boolean): RequestEntry[] {
  const fields = rows(value)
  if (!multipart || !Array.isArray(value)) return fields
  for (const [index, field] of fields.entries()) {
    const source = object(value[index])
    if (source.type !== 'file') continue
    const paths = Array.isArray(source.src) ? source.src : [source.src]
    field.fileNames = paths.map(fileName).filter(Boolean)
    field.value = ''
  }
  return fields
}

/** Postman query text is encoded; leave variable references intact for Postman to resolve. */
function encodeQueryComponent(value: string): string {
  return value.split(/(\{\{[^{}]*\}\})/g).map((part, index) => index % 2 ? part : encodeURIComponent(part)).join('')
}

/** Export only the active credentials, never the editor's values for inactive types. */
function exportAuth(editor: EditorState): ObjectValue {
  const get = (key: string): string => editor.authValues[key] ?? ''
  let type: string
  let values: Record<string, string>
  switch (editor.authType) {
    case 'bearer':
      type = 'bearer'
      values = {token: get('bearer-token')}
      break
    case 'basic':
      type = 'basic'
      values = {username: get('basic-username'), password: get('basic-password')}
      break
    case 'api-key':
      type = 'apikey'
      values = {key: get('api-key-name'), value: get('api-key-value'), in: get('api-key-location') === 'query' ? 'query' : 'header'}
      break
    default: return {type: 'noauth'}
  }
  return {type, [type]: Object.entries(values).map(([key, value]) => ({key, value, type: 'string'}))}
}

type ObjectValue = Record<string, unknown>
function object(value: unknown): ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {}
}
function text(value: unknown): string {
  return value == null ? '' : String(value)
}

/** Read ordered fields, including disabled rows and notes. */
function rows(value: unknown): RequestEntry[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => {
    const row = object(entry)
    return {...notes(row.description), enabled: row.disabled !== true, key: text(row.key), value: text(row.value)}
  })
}

/** Shared by file import and migration of the collection variables kept by older versions. */
export function importPostmanEnv(value: unknown, skipped: (key: string) => void = () => {}): LevelEnv {
  const env = createEnv()
  const values = new Map<string, string>()
  for (const row of rows(value)) {
    const name = row.key.trim()
    if (!name || /[{}]/.test(name)) { skipped(row.key); continue }
    if (!env.baseNames.includes(name)) addBaseName(env, name)
    // Merge duplicates in first-name order; the last enabled nonempty value wins.
    if (row.enabled && row.value !== '') values.set(name, row.value)
  }
  if (values.size) {
    const fork = createFork(env, crypto.randomUUID(), 'imported')
    for (const [name, value] of values) setForkValue(env, fork.id, name, value)
  }
  return env
}

/** Both schema versions also allow headers as newline-separated text. */
function headerRows(value: unknown): RequestEntry[] {
  if (typeof value !== 'string') return rows(value)
  return value.split(/\r?\n/).filter((line) => line.indexOf(':') > 0).map((line) => {
    const colon = line.indexOf(':')
    return {enabled: true, key: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim()}
  })
}

/** Editor query rows hold decoded text; the request builder encodes them when sending. */
function decodeQueryComponent(value: string): string {
  try { return decodeURIComponent(value.replace(/\+/g, ' ')) } catch { return value }
}

/**
 * Parse only the query text, so template hosts and relative addresses are never URL-validated.
 * decode converts each key and value into the text that the editor shows.
 */
function queryRows(address: string, decode: (text: string) => string): RequestEntry[] {
  const [beforeHash] = address.split('#')
  const question = beforeHash.indexOf('?')
  if (question === -1) return []
  return beforeHash.slice(question + 1).split('&').filter(Boolean).map((part) => {
    const equal = part.indexOf('=')
    return {enabled: true, key: decode(equal === -1 ? part : part.slice(0, equal)), value: decode(equal === -1 ? '' : part.slice(equal + 1))}
  })
}

/** Return query text as the file holds it. */
function keepText(value: string): string {
  return value
}

/**
 * Read a URL string or object into the editor's address and query rows.
 * isLiteralQuery keeps the query text of the file, for requests that turn off URL encoding.
 */
function readUrl(value: unknown, isLiteralQuery: boolean): {url: string; params: RequestEntry[]} {
  const decode = isLiteralQuery ? keepText : decodeQueryComponent
  if (typeof value === 'string') return {url: value, params: queryRows(value, decode)}
  const source = object(value)
  const sourceQuery = rows(source.query)
  const params = sourceQuery.map((row) => ({...row, key: decode(row.key), value: decode(row.value)}))
  if (typeof source.raw === 'string') {
    return {url: source.raw, params: Array.isArray(source.query) ? params : queryRows(source.raw, decode)}
  }
  const parts = (value: unknown, separator: string): string => Array.isArray(value)
    ? value.map((part) => typeof part === 'string' ? part : text(object(part).value)).join(separator) : text(value)
  const host = parts(source.host, '.')
  const path = parts(source.path, '/')
  // Only string paths carry an optional leading separator; array entries are literal segments.
  const addressPath = Array.isArray(source.path) ? `/${path}` : (path ? `/${path.replace(/^\//, '')}` : '')
  // Reconstruct from the original text so decoded delimiters stay inside their query components.
  const query = sourceQuery.filter((row) => row.enabled).map(({key, value}) => `${key}=${value}`).join('&')
  const url = (source.protocol ? `${text(source.protocol)}://` : '') + host
    + (source.port ? `:${text(source.port)}` : '') + addressPath + (query ? `?${query}` : '')
  return {url, params}
}

/** Import a supported collection atomically; no result is returned if an item is malformed. */
export function importPostmanCollection(fileText: string): {collection: ImportedCollection; warnings: string[]} {
  let parsed: unknown
  try { parsed = JSON.parse(fileText) } catch {
    throw new Error('This file is not valid JSON. Choose a Postman Collection v2.0 or v2.1 JSON file.')
  }
  const source = object(parsed)
  const info = object(source.info)
  const schema = text(info.schema)
  if (!/^https?:\/\/schema\.(?:getpostman|postman)\.com\/(?:json\/collection\/v2\.[01]\.0\/collection\.json|collection\/json\/v2\.[01]\.0\/draft-0[47]\/collection\.json)$/.test(schema)) {
    throw new Error('Unsupported file. Choose a Postman Collection v2.0 or v2.1 JSON file (info.schema must identify that version).')
  }
  if (typeof info.name !== 'string' || !info.name.trim() || !Array.isArray(source.item)) {
    throw new Error('This JSON is not a Postman collection. It needs a collection name and an item list.')
  }
  const dropped = new Map<string, Set<string>>()
  const warn = (kind: string, name: string): void => {
    if (!dropped.has(kind)) dropped.set(kind, new Set())
    dropped.get(kind)!.add(name)
  }
  let hasImportedFork = false
  const readEnv = (value: unknown, path: string): LevelEnv => {
    const env = importPostmanEnv(value, (key) => warn(`Invalid variable key ${JSON.stringify(key)} was skipped`, path))
    if (env.forks.length) hasImportedFork = true
    return env
  }
  /** Group warnings by dropped feature, including all affected paths instead of repeating messages. */
  const warnDropped = (value: unknown, name: string): void => {
    if (Array.isArray(value)) { value.forEach((entry) => warnDropped(entry, name)); return }
    for (const [key, part] of Object.entries(object(value))) {
      if (part == null || part === '' || (Array.isArray(part) && !part.length)) continue
      if (key === 'event' || key === 'script') warn('Scripts and events were dropped', name)
      else if (key === 'description' || key === 'response') continue
      else if (key === 'protocolProfileBehavior') continue
      else if (!['item', 'request', 'variable'].includes(key)) warnDropped(part, name)
    }
  }
  /** Keep the protocol settings of one level, and warn once for each setting that has no effect. */
  const readProtocolSettings = (value: unknown, name: string): {protocolSettings?: ProtocolSettings} => {
    if (value == null) return {}
    if (!isSettingsObject(value)) {
      warn('Protocol settings that are not a JSON object were dropped', name)
      return {}
    }
    for (const setting of unappliedSettings(value)) {
      warn(`The protocol setting ${setting.name} is kept for export but not applied`, name)
    }
    return {protocolSettings: value}
  }
  const readAuth = (value: unknown, editor: EditorState, name: string): void => {
    const auth = object(value)
    const type = text(auth.type)
    const attributes = auth[type]
    // v2.0 uses an object; v2.1 uses a list of key/value attributes.
    const get = (key: string): string => text(Array.isArray(attributes)
      ? object(attributes.find((entry) => object(entry).key === key)).value : object(attributes)[key])
    switch (type) {
      case '':
      case 'noauth': return
      case 'bearer':
        editor.authType = 'bearer'
        editor.authValues['bearer-token'] = get('token')
        return
      case 'basic':
        editor.authType = 'basic'
        editor.authValues['basic-username'] = get('username')
        editor.authValues['basic-password'] = get('password')
        return
      case 'apikey':
        editor.authType = 'api-key'
        editor.authValues['api-key-name'] = get('key')
        editor.authValues['api-key-value'] = get('value')
        editor.authValues['api-key-location'] = get('in') === 'query' ? 'query' : 'header'
        return
      default: warn(`Unsupported ${type} authorization was dropped; No auth is used`, name)
    }
  }
  /**
   * Decode folders, request metadata and supported body formats in source order.
   * inheritedSettings holds the protocol settings of the parents, with the inner folders first in priority.
   */
  const readItems = (
    items: unknown[], inheritedAuth: unknown, inheritedSettings: ProtocolSettings, parent: string
  ): ImportedItem[] => items.map((value) => {
    const item = object(value)
    if (typeof item.name !== 'string' || !item.name.trim()) throw new Error('Every Postman item needs a name.')
    const name = `${parent} / ${item.name}`
    warnDropped(item, name)
    const env = readEnv(item.variable, name)
    const ownSettings = readProtocolSettings(item.protocolProfileBehavior, name)
    const settings = {...inheritedSettings, ...ownSettings.protocolSettings}
    if (Array.isArray(item.item)) {
      const requests = readItems(item.item, item.auth ?? inheritedAuth, settings, name)
      return {name: item.name, ...notes(item.description), ...ownSettings, env, requests}
    }
    if ('item' in item || (typeof item.request !== 'string' && (!item.request || typeof item.request !== 'object' || Array.isArray(item.request)))) {
      throw new Error(`Postman item “${item.name}” needs a request or a folder item list.`)
    }
    const request = typeof item.request === 'string' ? {url: item.request} : object(item.request)
    warnDropped(request, name)
    const address = readUrl(request.url, keepsQueryText(settings))
    const editor: EditorState = {
      name: item.name, method: text(request.method) || 'GET', ...address,
      headers: headerRows(request.header), body: '', bodyType: 'json', authType: 'none',
      authValues: {
        'bearer-token': '', 'basic-username': '', 'basic-password': '', 'api-key-name': '',
        'api-key-value': '', 'api-key-location': 'header', 'custom-authorization': ''
      }
    }
    Object.assign(editor, notes(request.description), ownSettings)
    const itemNotes = notes(item.description)
    if (itemNotes.description) editor.itemDescription = itemNotes.description
    if (Array.isArray(item.response) && item.response.length) {
      editor.examples = item.response.map(importExample)
    }
    const body = object(request.body)
    if (body.mode === 'raw') {
      editor.body = text(body.raw)
      editor.bodyType = object(object(body.options).raw).language === 'json' ? 'json' : 'text'
    } else if (body.mode === 'urlencoded' || body.mode === 'formdata') {
      editor.bodyType = body.mode
      editor.fields = formFields(body[body.mode], body.mode === 'formdata')
    } else if (body.mode) warn(`The ${text(body.mode)} body was dropped`, name)
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(editor.method)) {
      warn(`Unsupported method ${editor.method} was changed to GET`, name)
      editor.method = 'GET'
    }
    readAuth(request.auth ?? inheritedAuth, editor, name)
    return {editor, env}
  })
  warnDropped(source, info.name)
  const ownSettings = readProtocolSettings(source.protocolProfileBehavior, info.name)
  const collection: ImportedCollection = {
    name: info.name, ...notes(info.description), ...ownSettings, env: readEnv(source.variable, info.name),
    requests: readItems(source.item, source.auth, ownSettings.protocolSettings ?? {}, info.name)
  }
  collection.chosenEnv = hasImportedFork ? 'imported' : null
  if (typeof info._postman_id === 'string') collection.postmanId = info._postman_id
  return {collection, warnings: [...dropped].map(([kind, names]) => `${kind} for: ${[...names].join(', ')}.`)}
}
