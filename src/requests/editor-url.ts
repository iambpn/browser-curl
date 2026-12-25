/** URL text helpers shared by editor synchronization and env resolution, before HTTP validation. */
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
 * Read query parameters from the search part of a URL, such as ?key=value.
 * Decode percent-encoded text, or keep the text as entered when isLiteral is true.
 * A variable reference can hold query delimiters in its name, so it always stays in one key or value.
 */
export function readEditorQuery(search: string, isLiteral: boolean): [key: string, value: string][] {
  if (!isLiteral) return [...new URLSearchParams(search.replace(/\{\{[^{}]*\}\}/g, encodeURIComponent))]
  const parts = search.replace(/^\?/, '').match(/(?:\{\{[^{}]*\}\}|[^&])+/g) ?? []
  return parts.map(literalQueryEntry)
}

/** Escape only the character that would start the fragment, because it cannot be part of a query. */
export function literalEditorParameter(value: string): string {
  const parts = value.split(/(\{\{[^{}]*\}\})/g)
  return parts.map((part, index) => index % 2 ? part : part.replaceAll('#', '%23')).join('')
}

/** Encode literal query text while leaving variable references available to the resolver and editor. */
export function encodeEditorParameter(value: string): string {
  return value.split(/(\{\{[^{}]*\}\})/g).map((part, index) =>
    index % 2 ? part : new URLSearchParams([['', part]]).toString().slice(1)
  ).join('')
}

