/** Decide how BrowserCurl follows the redirects of a request, and which headers each redirected request sends. */
import type {HeaderPair, HttpRequestPayload, WithheldHeaders} from './http-messages'
import type {ProtocolOptions} from './protocol-settings'

/** The number of redirects that browsers follow. It applies when the request sets no maximum. */
export const DEFAULT_REDIRECT_LIMIT = 20

/** The statuses that browsers follow when the response has a Location header. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** Typed headers that the browser does not send in the wanted form after a redirect. */
const REDIRECT_HEADERS = new Set(['referer', 'user-agent'])

/** Headers that describe the body. They go away together with the body. */
const BODY_HEADERS = new Set([
  'content-encoding', 'content-language', 'content-length', 'content-location', 'content-type'
])

/** One request in a chain of redirects. */
export interface RedirectHop {
  method: string
  url: URL
  headers: HeaderPair[]
  body?: string | Blob
}

/** A redirect that the browser reported for one request. */
export interface ReportedRedirect {
  status: number
  statusText: string
  headers: HeaderPair[]
  /** The Location value, or the full address for a redirect that the browser made itself. */
  location: string
  /** True when the browser changed the address before it sent anything, such as from http to https. */
  isInternal: boolean
}

/** Return true for a status that is a redirect when the response has a Location header. */
export function isRedirectStatus(status: number): boolean {
  return REDIRECT_STATUSES.has(status)
}

/**
 * Return true when BrowserCurl must send each redirected request itself, because the browser would send other headers.
 * This applies to typed Referer and User-Agent headers, an API key header, and every setting except URL encoding.
 */
export function needsOwnRedirects({headers, credentialHeaders, protocol}: HttpRequestPayload): boolean {
  const {disableUrlEncoding: _unrelated, ...redirectOptions} = protocol ?? {}
  if (Object.keys(redirectOptions).length || credentialHeaders?.length) return true
  return headers.some(([name]) => REDIRECT_HEADERS.has(name.trim().toLowerCase()))
}

/** Return true when both addresses have the same host and port. An upgrade from http to https is also the same server. */
function isSameServer(from: URL, to: URL): boolean {
  const isDowngrade = from.protocol === 'https:' && to.protocol === 'http:'
  return from.host === to.host && !isDowngrade
}

/**
 * List the lowercase names of the credential headers that a redirect must not send to its target.
 * credentialHeaders names headers that hold credentials, in addition to Authorization and Cookie.
 * Authorization needs the same protocol, host, and port, as in browsers, unless followAuthorizationHeader is on.
 */
export function withheldCredentials(
  from: URL,
  to: URL,
  headers: HeaderPair[],
  options: ProtocolOptions = {},
  credentialHeaders: readonly string[] = []
): string[] {
  const withheldNames = new Set<string>()
  if (!isSameServer(from, to)) {
    withheldNames.add('cookie')
    for (const name of credentialHeaders) withheldNames.add(name.toLowerCase())
  }
  if (from.origin !== to.origin) withheldNames.add('authorization')
  if (options.followAuthorizationHeader) withheldNames.delete('authorization')
  const sentNames = new Set(headers.map(([name]) => name.trim().toLowerCase()))
  return [...withheldNames].filter((name) => sentNames.has(name))
}

/** Describe the withheld headers of a redirect for the response, or return an empty list when there are none. */
export function withheldHeaders(names: string[], to: URL): WithheldHeaders[] {
  return names.length ? [{names, origin: to.origin}] : []
}

/**
 * Return the Referer value for a redirected request: the address of the request before it, as in Postman.
 * Another server gets the address without its query, because a query can hold secrets.
 */
function redirectReferer(from: URL, to: URL): string {
  const referer = new URL(from)
  referer.hash = ''
  if (!isSameServer(from, to)) referer.search = ''
  return referer.href
}

/** Return the full address of a redirect, or the Location text when it is not a valid address. */
export function redirectAddress(from: URL, location: string): string {
  try {
    return new URL(location, from).href
  } catch {
    return location
  }
}

/** Return the URL to request next. Throw when an extension cannot request the address. */
export function requestableRedirect(address: string): URL {
  const url = URL.canParse(address) ? new URL(address) : undefined
  const isHttp = url?.protocol === 'http:' || url?.protocol === 'https:'
  if (!url || !isHttp || url.username || url.password) {
    throw new Error(`The server redirects to ${address}, but BrowserCurl cannot open this address.`)
  }
  url.hash = ''
  return url
}

/** Return true when browsers replace the method with GET and drop the body for this redirect. */
function changesToGet(status: number, method: string): boolean {
  if (status === 303) return method !== 'GET' && method !== 'HEAD'
  return method === 'POST' && (status === 301 || status === 302)
}

/**
 * Build the request that follows a redirect, without the headers in withheldNames.
 * A Referer header gets the address of the request before it, or goes away with removeRefererHeaderOnRedirect.
 */
export function nextRedirectHop(
  hop: RedirectHop,
  url: URL,
  status: number,
  options: ProtocolOptions,
  withheldNames: readonly string[] = []
): RedirectHop {
  const droppedHeaders = new Set(withheldNames)
  if (options.removeRefererHeaderOnRedirect) droppedHeaders.add('referer')
  const next: RedirectHop = {...hop, url}
  if (!options.followOriginalHttpMethod && changesToGet(status, hop.method)) {
    next.method = 'GET'
    delete next.body
    for (const name of BODY_HEADERS) droppedHeaders.add(name)
  }
  next.headers = []
  for (const [name, value] of hop.headers) {
    const lowercaseName = name.trim().toLowerCase()
    if (droppedHeaders.has(lowercaseName)) continue
    const nextValue = lowercaseName === 'referer' ? redirectReferer(hop.url, url) : value
    next.headers.push([name, nextValue])
  }
  return next
}
