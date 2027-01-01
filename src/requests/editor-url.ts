/** URL text helpers shared by editor synchronization and env resolution, before HTTP validation. */
import type {EditorState} from '../history/request-state'
import type {RequestEntry} from './request-types'

/** Split editor text without validating or normalizing an unresolved URL. Skip delimiters inside references. */
export function editorUrlParts(text: string): {address: string; search: string; hash: string} {
  let query = -1
  let fragment = text.length
  for (const match of text.matchAll(/\{\{[^{}]*\}\}|[?#]/g)) {
    if (match[0] === '#') {
      fragment = match.index
      break
    }
    if (match[0] === '?' && query < 0) query = match.index
  }
  return {
    address: text.slice(0, query < 0 ? fragment : query),
    search: query < 0 ? '' : text.slice(query, fragment),
    hash: text.slice(fragment)
  }
}

/** Split literal text at the first equals sign outside variable references. */
function literalQueryEntry(text: string): [key: string, value: string] {
  const key = text.match(/^(?:\{\{[^{}]*\}\}|[^=])*/)?.[0] ?? ''
  return [key, text.slice(key.length + 1)]
}

/**
 * Read query parameters from the search part of a URL, such as ?key=value. The text stays as entered, without decoding.
 * A variable reference can hold query delimiters in its name, so it always stays in one key or value.
 */
export function readEditorQuery(search: string): [key: string, value: string][] {
  const parts = search.replace(/^\?/, '').match(/(?:\{\{[^{}]*\}\}|[^&])+/g) ?? []
  return parts.map(literalQueryEntry)
}

/**
 * Encode the characters that would change the query around a key or value, like Postman.
 * These are &, #, line breaks, tabs, and an equals sign in a key. All other text stays as entered.
 */
function encodeSeparators(text: string, isKey: boolean): string {
  return text.replace(isKey ? /[&#=\t\n\r]/g : /[&#\t\n\r]/g, encodeURIComponent)
}

/** Encode spaces at the end of a key or value, because the URL field does not keep spaces at its end. */
function encodeEndSpaces(text: string): string {
  return text.replace(/ +$/, encodeURIComponent)
}

/** Encode a query key or value for sending, after variable references have their values. */
function encodeQueryText(text: string, isKey: boolean): string {
  const separated = encodeSeparators(text, isKey)
  return encodeEndSpaces(separated)
}

/** Build the query text of one parameter for sending, after variable references have their values. */
export function queryParameter(key: string, value: string): string {
  return `${encodeQueryText(key, true)}=${encodeQueryText(value, false)}`
}

/** Encode text outside variable references, so the resolver and the editor can still read each reference. */
function encodeOutsideReferences(text: string, isKey: boolean): string {
  const parts = text.split(/(\{\{[^{}]*\}\})/g)
  const separated = parts.map((part, index) => index % 2 ? part : encodeSeparators(part, isKey)).join('')
  return encodeEndSpaces(separated)
}

/** Encode a query key for the URL field or an export, and keep its variable references. */
export function encodeEditorKey(key: string): string {
  return encodeOutsideReferences(key, true)
}

/** Encode a query value for the URL field or an export, and keep its variable references. */
export function encodeEditorValue(value: string): string {
  return encodeOutsideReferences(value, false)
}

/** Build the query text of one parameter for the URL field, and keep its variable references. */
export function editorQueryParameter({key, value}: {key: string; value: string}): string {
  return `${encodeEditorKey(key)}=${encodeEditorValue(value)}`
}

/** Decode query text like a form: a plus sign is a space, and percent codes are characters. Keep variable references. */
function decodeFormText(text: string): string {
  const protectedText = text.replace(/\{\{[^{}]*\}\}|&/g, encodeURIComponent)
  return new URLSearchParams(`text=${protectedText}`).get('text')!
}

/**
 * Return an editor state whose parameter rows hold the query text of its URL.
 * BrowserCurl 1.2.1 and earlier saved decoded rows, so this keeps their requests the same when they are sent.
 * A row that already matches the URL, is disabled, or is not in the URL stays unchanged.
 */
export function withQueryText<T extends Pick<EditorState, 'url' | 'params'>>(editor: T): T {
  const {search} = editorUrlParts(editor.url.trim())
  const unused = readEditorQuery(search)
  /** Take the URL parameter that this row describes, so that a repeated key uses each URL parameter once. */
  function restoreRow(row: RequestEntry): RequestEntry {
    if (!row.enabled) return row
    const text = editorQueryParameter(row)
    let index = unused.findIndex(([key, value]) => `${key}=${value}` === text)
    if (index === -1) {
      index = unused.findIndex(([key, value]) => decodeFormText(key) === row.key && decodeFormText(value) === row.value)
      if (index === -1) return row
      const [key, value] = unused[index]
      row = {...row, key, value}
    }
    unused.splice(index, 1)
    return row
  }
  return {...editor, params: editor.params.map(restoreRow)}
}
