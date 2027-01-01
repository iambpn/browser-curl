/**
 * Read Postman's per-request protocol settings (protocolProfileBehavior in a collection file).
 * Settings stay as plain data, so export returns every name and value, including those that BrowserCurl cannot apply.
 */

/** Settings by their Postman name, exactly as the collection file holds them. */
export type ProtocolSettings = Record<string, unknown>

/** The settings of one folder or collection that a request inherits from. */
export interface ProtocolLevel {
  name: string
  settings: ProtocolSettings
}

/** The settings that change how one request is sent. A missing field means the default behavior. */
export interface ProtocolOptions {
  /** False when the send stops at the first redirect. */
  followRedirects?: false
  /** The number of redirects to follow before the send fails. */
  maxRedirects?: number
  /** True when each redirect repeats the original method and body. */
  followOriginalHttpMethod?: true
  /** True when a redirect to another origin repeats the Authorization header. */
  followAuthorizationHeader?: true
  /** True when only the first request sends the Referer header. */
  removeRefererHeaderOnRedirect?: true
  /** True when the request sends no saved cookies and saves no cookies from its responses. */
  disableCookies?: true
  /** Lowercase names of the automatic headers to leave out. */
  disabledHeaders?: string[]
}

/** A setting that is kept for export but has no effect, with the reason to show the user. */
export interface UnappliedSetting {
  name: string
  value: unknown
  reason: string
}

/** The name of the setting that holds the automatic headers to leave out, as {header name: true}. */
export const DISABLED_HEADERS_SETTING = 'disabledSystemHeaders'

/**
 * The on/off settings that BrowserCurl applies, with their defaults.
 * Use followRedirects to follow redirects, followOriginalHttpMethod to keep the method and body on redirects,
 * followAuthorizationHeader to send Authorization to another origin, removeRefererHeaderOnRedirect to send Referer
 * only once, and disableCookies to leave the saved cookies alone.
 */
export const BOOLEAN_SETTING_DEFAULTS = new Map<string, boolean>([
  ['followRedirects', true],
  ['followOriginalHttpMethod', false],
  ['followAuthorizationHeader', false],
  ['removeRefererHeaderOnRedirect', false],
  ['disableCookies', false]
])

/** Headers that the network stack adds after every point where an extension can remove them. */
const PERMANENT_HEADERS = new Set([
  'cache-control', 'connection', 'content-length', 'host', 'pragma', 'transfer-encoding'
])

/** The characters that HTTP allows in a header name. A header rule with any other character fails. */
const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9a-z-]+$/i

/** Reasons for known Postman settings that a browser extension cannot apply. */
const UNAPPLIED_REASONS = new Map<string, string>([
  ['disableBodyPruning', 'GET and HEAD requests do not send a body.'],
  ['disableUrlEncoding', 'The browser always encodes spaces, quotes, and letters such as é, and leaves other text as entered.'],
  ['insecureHTTPParser', 'The browser reads HTTP responses itself.'],
  ['protocolVersion', 'The browser selects the HTTP version.'],
  ['strictSSL', 'The browser always checks certificates.'],
  ['tlsCipherSelection', 'The browser controls encryption.'],
  ['tlsDisabledProtocols', 'The browser controls encryption.'],
  ['tlsPreferServerCiphers', 'The browser controls encryption.']
])

/** Return true for a JSON object, but not for null or a list. */
export function isSettingsObject(value: unknown): value is ProtocolSettings {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Return true when BrowserCurl can leave out the automatic header with this name. */
export function isRemovableHeader(name: string): boolean {
  return HEADER_NAME_PATTERN.test(name) && !PERMANENT_HEADERS.has(name.toLowerCase())
}

/** Return true for a redirect limit that can be applied: a whole number that is 0 or more. */
function isRedirectLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}

/** Return false when BrowserCurl applies this setting but the value is not valid, such as text for an on/off setting. */
function isUsableValue(name: string, value: unknown): boolean {
  if (BOOLEAN_SETTING_DEFAULTS.has(name)) return typeof value === 'boolean'
  if (name === 'maxRedirects') return isRedirectLimit(value)
  return name !== DISABLED_HEADERS_SETTING || isSettingsObject(value)
}

/** Return true when the settings hold a value for this name that is not invalid. */
export function hasUsableSetting(settings: ProtocolSettings, name: string): boolean {
  return Object.hasOwn(settings, name) && isUsableValue(name, settings[name])
}

/**
 * Combine a request's settings with its inherited ones. levels go from the inner folder to the collection.
 * The innermost value of each setting applies, as in Postman. An invalid value is left out, so it hides no inherited value.
 * disabledSystemHeaders is one value, so its lists do not merge.
 */
export function resolveProtocolSettings(
  own: ProtocolSettings | undefined,
  levels: readonly ProtocolLevel[]
): ProtocolSettings {
  const resolved: ProtocolSettings = {}
  for (const settings of [own ?? {}, ...levels.map((level) => level.settings)]) {
    for (const [name, value] of Object.entries(settings)) {
      if (!Object.hasOwn(resolved, name) && isUsableValue(name, value)) resolved[name] = value
    }
  }
  return resolved
}

/** Read a setting without matching names that every object has, such as constructor. */
function settingValue(settings: ProtocolSettings, name: string): unknown {
  return Object.hasOwn(settings, name) ? settings[name] : undefined
}

/** List the lowercase names of the automatic headers that the settings turn off and that BrowserCurl can remove. */
function disabledHeaderNames(settings: ProtocolSettings): string[] {
  const disabled = settingValue(settings, DISABLED_HEADERS_SETTING)
  if (!isSettingsObject(disabled)) return []
  const names = new Set<string>()
  for (const [name, isDisabled] of Object.entries(disabled)) {
    if (isDisabled && isRemovableHeader(name)) names.add(name.toLowerCase())
  }
  return [...names]
}

/**
 * Return the settings that change how the request is sent, or undefined when it is sent the default way.
 * Unknown names and invalid values are ignored.
 */
export function readProtocolOptions(settings: ProtocolSettings): ProtocolOptions | undefined {
  const options: ProtocolOptions = {}
  if (settingValue(settings, 'followRedirects') === false) options.followRedirects = false
  if (settingValue(settings, 'followOriginalHttpMethod') === true) options.followOriginalHttpMethod = true
  if (settingValue(settings, 'followAuthorizationHeader') === true) options.followAuthorizationHeader = true
  if (settingValue(settings, 'removeRefererHeaderOnRedirect') === true) options.removeRefererHeaderOnRedirect = true
  if (settingValue(settings, 'disableCookies') === true) options.disableCookies = true
  const maxRedirects = settingValue(settings, 'maxRedirects')
  if (isRedirectLimit(maxRedirects)) options.maxRedirects = maxRedirects
  const disabledHeaders = disabledHeaderNames(settings)
  if (disabledHeaders.length) options.disabledHeaders = disabledHeaders
  return Object.keys(options).length ? options : undefined
}

/** Return true for the name of a setting that BrowserCurl applies when its value is valid. */
function isSupportedSetting(name: string): boolean {
  return BOOLEAN_SETTING_DEFAULTS.has(name) || name === 'maxRedirects' || name === DISABLED_HEADERS_SETTING
}

/** Return the reason why BrowserCurl does not apply a setting. */
function unappliedReason(name: string): string {
  if (isSupportedSetting(name)) return 'The value is not valid.'
  return UNAPPLIED_REASONS.get(name) ?? 'BrowserCurl does not know this setting.'
}

/** List the turned-off headers that the browser sends anyway. */
function unappliedHeaders(disabled: ProtocolSettings): UnappliedSetting[] {
  const unapplied: UnappliedSetting[] = []
  for (const [header, value] of Object.entries(disabled)) {
    if (!value || isRemovableHeader(header)) continue
    const reason = 'The browser always controls this header.'
    unapplied.push({name: `${DISABLED_HEADERS_SETTING}.${header}`, value, reason})
  }
  return unapplied
}

/** List the settings that BrowserCurl keeps for export but cannot apply, in their file order. */
export function unappliedSettings(settings: ProtocolSettings): UnappliedSetting[] {
  const unapplied: UnappliedSetting[] = []
  for (const [name, value] of Object.entries(settings)) {
    if (name === DISABLED_HEADERS_SETTING && isSettingsObject(value)) {
      const headers = unappliedHeaders(value)
      unapplied.push(...headers)
    } else if (!isSupportedSetting(name) || !isUsableValue(name, value)) {
      unapplied.push({name, value, reason: unappliedReason(name)})
    }
  }
  return unapplied
}

/** Sort the keys of every nested object, so equal settings give equal JSON. */
function sortKeys(_key: string, value: unknown): unknown {
  if (!isSettingsObject(value)) return value
  const entries = Object.entries(value)
  entries.sort(([first], [second]) => first < second ? -1 : 1)
  return Object.fromEntries(entries)
}

/** Return text that is equal for settings with equal values. Missing and empty settings are equal. */
export function protocolSettingsText(settings: ProtocolSettings | undefined): string {
  return JSON.stringify(settings ?? {}, sortKeys)
}
