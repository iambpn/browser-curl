/**
 * Set headers that fetch() cannot send, such as Cookie, Origin, Referer, and User-Agent.
 * Chromium uses declarativeNetRequest session rules. Firefox uses a blocking webRequest listener.
 * Both remove the extension's own Origin header when the editor has no Origin header, so the request matches curl.
 * Both also report the request headers that the browser sends, through a webRequest onSendHeaders listener.
 * Both report responses as well, because fetch() hides the Set-Cookie header, and the status and target of a redirect.
 */
import {isRedirectStatus} from './redirects.ts'
import type {HeaderPair} from './http-messages'
import type {ReportedResponse} from './redirects'

/** The headers to add to the fetch() call that runs while the rule is active. */
export type SendWithRule<T> = (markerHeaders: HeaderPair[]) => Promise<T>

/**
 * Receive the request headers that the browser reports just before it sends the request.
 * Names are lowercase. The browser leaves out some headers, such as Host and Content-Length.
 * A redirect can call the recorder again with the headers of the next request.
 */
export type SentHeadersRecorder = (headers: HeaderPair[]) => void

/** Receive each response that the browser reports, or undefined when it reports that the request failed. */
export type ResponseRecorder = (response: ReportedResponse | undefined) => void

/** Extra work for one fetch() call: automatic headers to remove, and a receiver for each response of the call. */
export interface HeaderRuleOptions {
  removedHeaders?: string[]
  recordResponse?: ResponseRecorder
}

/**
 * Run one fetch() call while the browser rewrites its locked headers.
 * The runner removes the rule after the send callback resolves or fails.
 * recordSentHeaders receives the headers that the browser reports for this request, if it reports them before the send ends.
 */
export type HeaderRuleRunner = <T>(
  url: URL,
  ruleHeaders: HeaderPair[],
  send: SendWithRule<T>,
  recordSentHeaders: SentHeadersRecorder,
  options?: HeaderRuleOptions
) => Promise<T>

/** One HTTP header in a webRequest event. Binary headers have no text value. */
interface WebRequestHeader {
  name: string
  value?: string
}

/** One response header in a webRequest event. A value that is not UTF-8 arrives as bytes in binaryValue. */
interface WebResponseHeader extends WebRequestHeader {
  binaryValue?: ArrayBuffer | number[]
}

/** The URL patterns that the webRequest listeners watch. The host permissions cover the same sites. */
const WEB_REQUEST_URLS = ['http://*/*', 'https://*/*']

/**
 * Return the pattern for the addresses that receive the typed headers of a request: the same host and port.
 * An http request also matches https, because browsers and servers often upgrade it. An https request never matches http.
 */
function sameHostPattern(url: URL): string {
  const scheme = url.protocol === 'https:' ? 'https' : 'https?'
  const host = url.host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return `^${scheme}://${host}/`
}

/**
 * Convert webRequest headers into pairs with lowercase names. Headers without a text value are left out.
 * Firefox joins several Set-Cookie values with line breaks, so each line becomes its own pair.
 */
function toHeaderPairs(headers: WebRequestHeader[] = []): HeaderPair[] {
  const pairs: HeaderPair[] = []
  for (const header of headers) {
    if (header.value === undefined) continue
    const name = header.name.toLowerCase()
    const values = name === 'set-cookie' ? header.value.split('\n') : [header.value]
    for (const value of values) pairs.push([name, value])
  }
  return pairs
}

/** Write each byte outside ASCII as a percent code, as browsers do for the address of a redirect. */
function percentEncodeBytes(bytes: Iterable<number>): string {
  let text = ''
  for (const byte of bytes) {
    text += byte < 0x80 ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase()}`
  }
  return text
}

/** Return the text of a Location header, or undefined when the browser reports no value. */
type LocationReader = (header: WebResponseHeader) => string | undefined

/** Read a Location header in Chromium, which reports UTF-8 as text and any other encoding as bytes. */
function chromiumLocation({value, binaryValue}: WebResponseHeader): string | undefined {
  if (value !== undefined || !binaryValue) return value
  const bytes = new Uint8Array(binaryValue)
  return percentEncodeBytes(bytes)
}

/** Read a Location header in Firefox, which reports each byte as one character. */
function firefoxLocation({value}: WebResponseHeader): string | undefined {
  if (value === undefined) return undefined
  const bytes = Array.from(value, (character) => character.charCodeAt(0))
  return percentEncodeBytes(bytes)
}

/** Read the reason text from a status line, such as Found from HTTP/1.1 302 Found. */
function statusLineText(statusLine: string | undefined): string {
  const match = statusLine?.match(/^\S+ \d+ ?(.*)$/)
  return match?.[1] ?? ''
}

/** The fields of an onHeadersReceived event that describe a response. */
interface ResponseHeaderDetails {
  statusCode: number
  statusLine?: string
  responseHeaders?: WebResponseHeader[]
}

/** Describe a response from the server. Only a redirect status with a Location header sets location. */
function serverResponse(details: ResponseHeaderDetails, readLocation: LocationReader): ReportedResponse {
  const status = details.statusCode
  const headers = toHeaderPairs(details.responseHeaders)
  const response: ReportedResponse = {
    status, statusText: statusLineText(details.statusLine), headers, isInternal: false
  }
  if (!isRedirectStatus(status)) return response
  const locationHeader = details.responseHeaders?.find(({name}) => name.toLowerCase() === 'location')
  const location = locationHeader && readLocation(locationHeader)
  if (location !== undefined) response.location = location
  return response
}

/** Chromium's tab ID for requests that do not come from a tab, such as service worker requests. */
const TAB_ID_NONE = -1

/** Remove session rules that a previous service worker instance did not remove. */
async function removeStaleSessionRules(): Promise<void> {
  const rules = await chrome.declarativeNetRequest.getSessionRules()
  if (!rules.length) return
  const removeRuleIds = rules.map((rule) => rule.id)
  await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds})
}

/** Build the header operations for one Chromium rule. removedHeaders holds lowercase names. */
function chromiumHeaderOperations(
  ruleHeaders: HeaderPair[],
  removedHeaders: string[]
): chrome.declarativeNetRequest.ModifyHeaderInfo[] {
  const {HeaderOperation} = chrome.declarativeNetRequest
  const operations: chrome.declarativeNetRequest.ModifyHeaderInfo[] = []
  const removedNames = new Set(['origin', ...removedHeaders])
  for (const [header, value] of ruleHeaders) {
    operations.push({header, operation: HeaderOperation.SET, value})
    removedNames.delete(header)
  }
  for (const header of removedNames) operations.push({header, operation: HeaderOperation.REMOVE})
  return operations
}

/** The receivers of browser reports for one running Chromium request. */
interface ChromiumPendingRequest {
  recordSentHeaders: SentHeadersRecorder
  recordResponse?: ResponseRecorder
}

/**
 * Create the Chromium rule runner.
 * Rules match by host and port, so the runner sends one request at a time for each of them.
 * Requests to different hosts still run in parallel.
 * The same one-request-per-host order lets the runner match each new browser request ID to its request by host.
 * A redirect keeps the request ID, so reports about a redirected request do not reach another request on that host.
 */
export function createChromiumHeaderRuleRunner(): HeaderRuleRunner {
  const ready = removeStaleSessionRules()
  const hostQueues = new Map<string, Promise<void>>()
  const extensionOrigin = new URL(chrome.runtime.getURL('')).origin
  /** The running request on each host. */
  const pendingByHost = new Map<string, ChromiumPendingRequest>()
  /** Requests by the browser's request ID, until the browser reports the end of the request. */
  const pendingByRequestId = new Map<string, ChromiumPendingRequest>()
  let nextRuleId = 1

  /**
   * Link a new browser request to the running request for the same host.
   * Requests from web pages and other extensions are ignored.
   */
  function linkChromiumRequest(details: chrome.webRequest.WebRequestBodyDetails): void {
    if (details.initiator !== extensionOrigin || pendingByRequestId.has(details.requestId)) return
    const pending = pendingByHost.get(new URL(details.url).host)
    if (pending) pendingByRequestId.set(details.requestId, pending)
  }

  /** Pass the headers that Chromium sends to the linked request. */
  function recordChromiumSentHeaders(details: chrome.webRequest.WebRequestHeadersDetails): void {
    const pending = pendingByRequestId.get(details.requestId)
    pending?.recordSentHeaders(toHeaderPairs(details.requestHeaders))
  }

  /** Pass a response from the server to the linked request. */
  function recordChromiumResponse(details: chrome.webRequest.WebResponseHeadersDetails): void {
    const response = serverResponse(details, chromiumLocation)
    pendingByRequestId.get(details.requestId)?.recordResponse?.(response)
  }

  /**
   * Pass a redirect that Chromium made itself, such as an upgrade to https, to the linked request.
   * Redirects from the server arrive here too, after recordChromiumResponse reported them.
   */
  function recordChromiumInternalRedirect(details: chrome.webRequest.WebRedirectionResponseDetails): void {
    pendingByRequestId.get(details.requestId)?.recordResponse?.({
      status: details.statusCode,
      statusText: statusLineText(details.statusLine),
      headers: [],
      location: details.redirectUrl,
      isInternal: true
    })
  }

  /** Tell the linked request that it failed, and remove the link. */
  function recordChromiumFailure(details: {requestId: string}): void {
    pendingByRequestId.get(details.requestId)?.recordResponse?.(undefined)
    pendingByRequestId.delete(details.requestId)
  }

  /** Remove the link after Chromium reports the end of a request. */
  function forgetChromiumRequest(details: {requestId: string}): void {
    pendingByRequestId.delete(details.requestId)
  }

  const watchedRequests = {urls: WEB_REQUEST_URLS, tabId: TAB_ID_NONE}
  chrome.webRequest.onBeforeRequest.addListener(linkChromiumRequest, watchedRequests)
  // extraHeaders makes Chromium report Cookie, Referer, Origin, Accept-Language, Accept-Encoding, and Set-Cookie.
  chrome.webRequest.onSendHeaders.addListener(
    recordChromiumSentHeaders,
    watchedRequests,
    ['requestHeaders', 'extraHeaders']
  )
  chrome.webRequest.onHeadersReceived.addListener(
    recordChromiumResponse,
    watchedRequests,
    ['responseHeaders', 'extraHeaders']
  )
  chrome.webRequest.onBeforeRedirect.addListener(recordChromiumInternalRedirect, watchedRequests)
  chrome.webRequest.onCompleted.addListener(forgetChromiumRequest, watchedRequests)
  chrome.webRequest.onErrorOccurred.addListener(recordChromiumFailure, watchedRequests)

  /** Wait for earlier requests to the same host, run the task, and then let the next request start. */
  async function runInHostQueue<T>(host: string, task: () => Promise<T>): Promise<T> {
    const previous = hostQueues.get(host) ?? Promise.resolve()
    let release = (): void => {}
    /** Store the function that lets the next request for this host start. */
    function storeRelease(resolve: () => void): void {
      release = resolve
    }
    const current = new Promise<void>(storeRelease)
    hostQueues.set(host, current)
    await previous
    try {
      return await task()
    } finally {
      release()
      if (hostQueues.get(host) === current) hostQueues.delete(host)
    }
  }

  /**
   * Add session rules for the request, send it, and remove the rules.
   * The typed headers apply only to the same host and port. The extension's Origin header is removed on subdomains too,
   * at a lower priority, so an Origin header that another request sets there stays.
   */
  async function runWithChromiumRule<T>(
    url: URL,
    ruleHeaders: HeaderPair[],
    send: SendWithRule<T>,
    recordSentHeaders: SentHeadersRecorder,
    {removedHeaders = [], recordResponse}: HeaderRuleOptions = {}
  ): Promise<T> {
    await ready
    const {ResourceType, RuleActionType} = chrome.declarativeNetRequest
    const ownRequests: chrome.declarativeNetRequest.RuleCondition = {
      initiatorDomains: [chrome.runtime.id],
      tabIds: [TAB_ID_NONE],
      resourceTypes: [ResourceType.XMLHTTPREQUEST, ResourceType.OTHER]
    }
    const originRule: chrome.declarativeNetRequest.Rule = {
      id: nextRuleId,
      priority: 1,
      action: {type: RuleActionType.MODIFY_HEADERS, requestHeaders: chromiumHeaderOperations([], [])},
      condition: {...ownRequests, requestDomains: [url.hostname]}
    }
    const headerRule: chrome.declarativeNetRequest.Rule = {
      id: nextRuleId + 1,
      priority: 2,
      action: {
        type: RuleActionType.MODIFY_HEADERS,
        requestHeaders: chromiumHeaderOperations(ruleHeaders, removedHeaders)
      },
      condition: {...ownRequests, regexFilter: sameHostPattern(url)}
    }
    nextRuleId += 2

    /** Keep the rules and the report receivers active only while this request is in the network stack. */
    async function sendWithRule(): Promise<T> {
      await chrome.declarativeNetRequest.updateSessionRules({addRules: [originRule, headerRule]})
      pendingByHost.set(url.host, {recordSentHeaders, recordResponse})
      try {
        return await send([])
      } finally {
        pendingByHost.delete(url.host)
        await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds: [originRule.id, headerRule.id]})
      }
    }
    return runInHostQueue(url.host, sendWithRule)
  }

  return runWithChromiumRule
}

/** The fields of a Firefox onHeadersReceived event that the listener uses. */
interface FirefoxResponseDetails extends ResponseHeaderDetails {
  requestId: string
}

/** The fields of a Firefox onBeforeSendHeaders or onSendHeaders event that the listeners use. */
interface FirefoxHeaderDetails {
  requestId: string
  url: string
  requestHeaders?: WebRequestHeader[]
}

/** The reply of the Firefox onBeforeSendHeaders listener. An empty reply keeps the headers unchanged. */
interface FirefoxHeaderChange {
  requestHeaders?: WebRequestHeader[]
}

/** The header changes and the report receivers of one running Firefox request. */
interface FirefoxPendingRequest {
  /** Matches the addresses that receive ruleHeaders. */
  addressPattern: RegExp
  ruleHeaders: HeaderPair[]
  removedHeaders: string[]
  recordResponse?: ResponseRecorder
  recordSentHeaders: SentHeadersRecorder
}

/** The request header that links a Firefox request to its rule headers. The listener removes it before sending. */
const FIREFOX_MARKER_HEADER = 'x-browsercurl-request'

/**
 * Create the Firefox rule runner.
 * Each request carries a unique marker header, so parallel requests to one host do not share headers.
 * The marker also links the browser's request ID to the request, so the reported headers reach the right request.
 */
export function createFirefoxHeaderRuleRunner(): HeaderRuleRunner {
  const pendingRequests = new Map<string, FirefoxPendingRequest>()
  /** The marker of each running request, by the browser's request ID. */
  const markersByRequestId = new Map<string, string>()

  /**
   * Replace locked headers on marked requests and remove the marker header.
   * A redirected request has no marker, but it keeps the request ID and the headers of the request before it.
   */
  function rewriteRequestHeaders(details: FirefoxHeaderDetails): FirefoxHeaderChange {
    const headers = details.requestHeaders ?? []
    const marker = headers.find((header) => header.name.toLowerCase() === FIREFOX_MARKER_HEADER)
    const markerValue = marker ? marker.value ?? '' : markersByRequestId.get(details.requestId)
    if (markerValue === undefined) return {}

    const pending = pendingRequests.get(markerValue)
    if (pending) markersByRequestId.set(details.requestId, markerValue)
    const newHeaders = pending?.addressPattern.test(details.url) ? pending.ruleHeaders : []
    const replacedNames = new Set(pending?.removedHeaders)
    for (const [name] of pending?.ruleHeaders ?? []) replacedNames.add(name)
    replacedNames.add(FIREFOX_MARKER_HEADER)
    replacedNames.add('origin')
    const requestHeaders: WebRequestHeader[] = []
    for (const header of headers) {
      const name = header.name.toLowerCase()
      if (!replacedNames.has(name)) requestHeaders.push(header)
    }
    for (const [name, value] of newHeaders) requestHeaders.push({name, value})
    return {requestHeaders}
  }

  /** Pass the headers that Firefox sends, after the rewrite, to the request that the marker identified. */
  function recordFirefoxSentHeaders(details: FirefoxHeaderDetails): void {
    const marker = markersByRequestId.get(details.requestId)
    if (marker === undefined) return
    const pending = pendingRequests.get(marker)
    pending?.recordSentHeaders(toHeaderPairs(details.requestHeaders))
  }

  /** Pass a response from the server to the request that the marker identified. */
  function recordFirefoxResponse(details: FirefoxResponseDetails): void {
    const marker = markersByRequestId.get(details.requestId)
    if (marker === undefined) return
    const response = serverResponse(details, firefoxLocation)
    pendingRequests.get(marker)?.recordResponse?.(response)
  }

  /** Tell the request that the marker identified that it failed. */
  function recordFirefoxFailure(details: {requestId: string}): void {
    const marker = markersByRequestId.get(details.requestId)
    if (marker !== undefined) pendingRequests.get(marker)?.recordResponse?.(undefined)
  }

  browser.webRequest.onBeforeSendHeaders.addListener(
    rewriteRequestHeaders,
    {urls: WEB_REQUEST_URLS},
    ['blocking', 'requestHeaders']
  )
  browser.webRequest.onSendHeaders.addListener(
    recordFirefoxSentHeaders,
    {urls: WEB_REQUEST_URLS},
    ['requestHeaders']
  )
  browser.webRequest.onHeadersReceived.addListener(
    recordFirefoxResponse,
    {urls: WEB_REQUEST_URLS},
    ['responseHeaders']
  )
  browser.webRequest.onErrorOccurred.addListener(recordFirefoxFailure, {urls: WEB_REQUEST_URLS})

  /** Remove the request ID links of a finished request. Firefox sends no headers for a request that fails early. */
  function forgetRequestIds(marker: string): void {
    for (const [requestId, requestMarker] of markersByRequestId) {
      if (requestMarker === marker) markersByRequestId.delete(requestId)
    }
  }

  /** Store the header changes and the report receivers under a new marker value while the request runs. */
  async function runWithFirefoxRule<T>(
    url: URL,
    ruleHeaders: HeaderPair[],
    send: SendWithRule<T>,
    recordSentHeaders: SentHeadersRecorder,
    {removedHeaders = [], recordResponse}: HeaderRuleOptions = {}
  ): Promise<T> {
    const marker = crypto.randomUUID()
    const addressPattern = new RegExp(sameHostPattern(url))
    pendingRequests.set(marker, {addressPattern, ruleHeaders, removedHeaders, recordSentHeaders, recordResponse})
    try {
      return await send([[FIREFOX_MARKER_HEADER, marker]])
    } finally {
      pendingRequests.delete(marker)
      forgetRequestIds(marker)
    }
  }

  return runWithFirefoxRule
}
