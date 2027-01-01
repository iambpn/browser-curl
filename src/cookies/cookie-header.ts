/** Join the saved cookies with a Cookie header that the user typed. */
import type {HeaderPair} from '../requests/http-messages'
import type {CookiePair} from './cookie-jar'

/** Return the name of one cookie in a Cookie header. A cookie without an equals sign has an empty name. */
function typedCookieName(text: string): string {
  const separator = text.indexOf('=')
  return separator === -1 ? '' : text.slice(0, separator).trim()
}

/**
 * Return the headers with one Cookie header that holds the typed cookies and then the saved ones.
 * A typed cookie replaces the saved cookies with the same name. Without a saved cookie to add, the headers stay unchanged.
 */
export function withSavedCookies(headers: HeaderPair[], savedCookies: CookiePair[]): HeaderPair[] {
  const otherHeaders: HeaderPair[] = []
  const typedValues: string[] = []
  for (const header of headers) {
    const [name, value] = header
    if (name.trim().toLowerCase() !== 'cookie') otherHeaders.push(header)
    else if (value.trim()) typedValues.push(value)
  }
  const typedCookies = typedValues.join(';').split(';')
  const typedNames = new Set(typedCookies.filter((text) => text.trim()).map(typedCookieName))
  const addedCookies = savedCookies.filter(({name}) => !typedNames.has(name))
  if (!addedCookies.length) return headers
  const values = [...typedValues, ...addedCookies.map(({text}) => text)]
  return [...otherHeaders, ['Cookie', values.join('; ')]]
}
