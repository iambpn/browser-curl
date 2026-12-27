/** Split JSON text into colored parts. Invalid and unfinished JSON is allowed, so an editor can use it while the user types. */

/**
 * The colored parts of JSON text. Each value is also the suffix of a `json-` CSS class.
 * - `key`: a property name in quotes.
 * - `string`: a string value in quotes.
 * - `number`: a number.
 * - `literal`: `true`, `false`, or `null`.
 * - `variable`: a `{{name}}` reference outside quotes.
 */
export type JsonTokenKind = 'key' | 'string' | 'number' | 'literal' | 'variable'

/** One colored part. `end` is the index after its last character. */
export interface JsonToken {
  start: number
  end: number
  kind: JsonTokenKind
}

/** Longer text stays plain, because thousands of colored elements make the panel slow. */
const JSON_COLOR_LIMIT = 200_000

/** Groups in order: a string, the colon that makes the string a key, a variable reference, a number, and a literal. */
const TOKEN_PATTERN = /("[^"\\\n]*(?:\\.[^"\\\n]*)*"?)(\s*:)?|(\{\{[^{}\n]*\}\})|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|\b(true|false|null)\b/g

/** List the colored parts in text order. Punctuation and unknown text have no token. */
export function jsonTokens(text: string): JsonToken[] {
  const tokens: JsonToken[] = []
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const [whole, quoted, colon, variable, number] = match
    let kind: JsonTokenKind = 'literal'
    if (quoted) kind = colon ? 'key' : 'string'
    else if (variable) kind = 'variable'
    else if (number) kind = 'number'
    const start = match.index
    const length = quoted?.length ?? whole.length
    tokens.push({start, end: start + length, kind})
  }
  return tokens
}

/** Check for a JSON object or array, or for a cut-off body that its Content-Type describes as JSON. */
export function isJsonText(text: string, contentType = ''): boolean {
  if (/[/+]json\b/i.test(contentType)) return true
  if (!/^\s*[[{]/.test(text)) return false
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** Build DOM nodes for the text. Colored parts are spans, and the combined text content equals the input. */
export function jsonNodes(text: string): (Node | string)[] {
  if (text.length > JSON_COLOR_LIMIT) return [text]
  const nodes: (Node | string)[] = []
  let position = 0
  for (const {start, end, kind} of jsonTokens(text)) {
    if (start > position) nodes.push(text.slice(position, start))
    const part = document.createElement('span')
    part.className = `json-${kind}`
    part.textContent = text.slice(start, end)
    nodes.push(part)
    position = end
  }
  if (position < text.length) nodes.push(text.slice(position))
  return nodes
}
