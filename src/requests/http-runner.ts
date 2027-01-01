/**
 * Send HTTP requests for the sidebar from the background context.
 * The extension has host access, so the browser does not apply CORS checks to these requests.
 */
import {sortRequestHeaders} from './locked-headers.ts'
import type {HeaderRuleRunner, SentHeadersRecorder} from './header-rules'
import {HTTP_REQUEST_PORT, REQUEST_TIMEOUT_MS} from './http-messages.ts'
import {createSavedRequest, deleteSavedRequest, finishSavedRequest} from '../history/request-store.ts'
import {
  DEFAULT_REDIRECT_LIMIT, isSameServer, nextRedirectHop, redirectAddress, requestableRedirect, withheldCredentials,
  withheldHeaders
} from './redirects.ts'
import type {RedirectHop, ReportedResponse} from './redirects'
import {withSavedCookies} from '../cookies/cookie-header.ts'
import type {CookieJar, CookiePair} from '../cookies/cookie-jar'
import type {CookieJars} from '../cookies/cookie-service'
import {historyResult, newSavedRequest} from '../history/request-state.ts'
import {isExtensionPage} from '../shared/messaging.ts'
import {DEFAULT_SETTINGS, loadSettings, megabytesToBytes} from '../settings/settings.ts'
import type {SizeSettings} from '../settings/settings.ts'
import type {
  CookieProblem,
  HeaderPair,
  HttpRequestPayload,
  HttpResponsePayload,
  HttpResultMessage,
  HttpSendMessage,
  RedirectCookies,
  UploadPart,
  HttpControlMessage,
  WithheldHeaders
} from './http-messages'

/**
 * Media types that are text, in addition to every text/* type.
 * The panel shows these bodies. It does not show other types, such as images, because their bytes are not text.
 */
const TEXT_MEDIA_TYPE_PATTERN = /json|xml|javascript|ecmascript|yaml|toml|graphql|csv|x-www-form-urlencoded/

/** Return true when the Content-Type is a text type. A missing Content-Type counts as text. */
export function isTextContentType(contentType: string | null): boolean {
  const [mediaType] = (contentType ?? '').split(';')
  const type = mediaType.trim().toLowerCase()
  if (!type || type.startsWith('text/')) return true
  return TEXT_MEDIA_TYPE_PATTERN.test(type)
}

/** Join body chunks into one byte array. */
function joinChunks(chunks: Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * Read the response body up to maxBytes.
 * If the body is larger, this keeps the first maxBytes bytes and cancels the rest of the download.
 */
async function readLimitedBody(
  response: Response,
  maxBytes: number
): Promise<{bytes: Uint8Array; isTruncated: boolean}> {
  const reader = response.body?.getReader()
  if (!reader) return {bytes: new Uint8Array(), isTruncated: false}
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const {done, value} = await reader.read()
    if (done) return {bytes: joinChunks(chunks, size), isTruncated: false}
    const remaining = maxBytes - size
    if (value.byteLength > remaining) {
      chunks.push(value.subarray(0, remaining))
      await reader.cancel()
      return {bytes: joinChunks(chunks, maxBytes), isTruncated: true}
    }
    chunks.push(value)
    size += value.byteLength
  }
}

/** The longest wait, in milliseconds, for the browser to report the response or a failure after fetch() ends. */
const RESPONSE_REPORT_WAIT_MS = 1000

/** The parts of a send that every request in a chain of redirects shares. */
interface SendContext {
  signal: AbortSignal
  runWithHeaderRules: HeaderRuleRunner
  recordSentHeaders: SentHeadersRecorder
  /** Lowercase names of the automatic headers to leave out. */
  disabledHeaders: string[]
  /** The saved cookies to send and to update. Missing when the request leaves them alone. */
  cookieJar?: CookieJar
  /** Collects the credential headers that redirects leave out. The caller reads the list after a failure too. */
  withheld: WithheldHeaders[]
}

/**
 * The end of one request. response is missing for a redirect, because fetch() hides it.
 * reported is missing when the browser did not report the response in time.
 */
interface HopResult {
  response?: Response
  reported?: ReportedResponse
  startedAt: number
}

/** The end of the whole send. redirectTarget is set when the send stopped at a redirect. */
interface ChainResult extends HopResult {
  url: string
  redirectTarget?: string
  redirectCookies: RedirectCookies[]
  cookieProblem?: CookieProblem
}

/** Return the turned-off headers that the user did not enter. An entered header is always sent. */
function automaticHeadersToRemove(disabledHeaders: string[], enteredHeaders: HeaderPair[]): string[] {
  const enteredNames = new Set(enteredHeaders.map(([name]) => name.toLowerCase()))
  return disabledHeaders.filter((name) => !enteredNames.has(name))
}

/** Wait for a promise up to a time limit. Resolve with undefined when the time ends. */
function waitUpTo<T>(promise: Promise<T>, milliseconds: number): Promise<T | undefined> {
  /** Resolve after the time limit. */
  function startTimer(resolve: (value: undefined) => void): void {
    setTimeout(resolve, milliseconds)
  }
  return Promise.race([promise, new Promise<undefined>(startTimer)])
}

/** Return the Set-Cookie values that the browser reported for a response. */
function setCookieValues(reported: ReportedResponse | undefined): string[] {
  const pairs = reported?.headers.filter(([name]) => name === 'set-cookie') ?? []
  return pairs.map(([, value]) => value)
}

/** Return the headers of a request with the saved cookies for its address. Throw when the cookies are not readable. */
async function headersWithCookies(hop: RedirectHop, context: SendContext): Promise<HeaderPair[]> {
  if (!context.cookieJar || context.disabledHeaders.includes('cookie')) return hop.headers
  let savedCookies: CookiePair[]
  try {
    savedCookies = await context.cookieJar.cookiesFor(hop.url)
  } catch {
    throw new Error(`Could not read the saved cookies, so nothing was sent to ${hop.url.origin}. Open Cookies and select Delete all.`)
  }
  return withSavedCookies(hop.headers, savedCookies)
}

/**
 * Send one request with the locked headers and the saved cookies applied.
 * fetch() never follows a redirect, so a redirect ends the request and the result holds what the browser reported about it.
 * The browser can report a response after fetch() returns, so the request waits for the report.
 */
async function sendHop(hop: RedirectHop, context: SendContext): Promise<HopResult> {
  const headerPairs = await headersWithCookies(hop, context)
  const {fetchHeaders, ruleHeaders} = sortRequestHeaders(headerPairs)
  const enteredHeaders = [...fetchHeaders, ...ruleHeaders]
  const removedHeaders = automaticHeadersToRemove(context.disabledHeaders, enteredHeaders)
  const report = Promise.withResolvers<ReportedResponse | undefined>()

  /** Return the reported response after fetch() ended. */
  function readReport(): Promise<ReportedResponse | undefined> {
    return waitUpTo(report.promise, RESPONSE_REPORT_WAIT_MS)
  }

  /** Start fetch() after the rule is active. The rule stays active until the response headers arrive. */
  async function startFetch(markerHeaders: HeaderPair[]): Promise<HopResult> {
    const headers = new Headers(fetchHeaders)
    for (const [name, value] of markerHeaders) headers.set(name, value)
    const startedAt = performance.now()
    let response: Response
    try {
      response = await fetch(hop.url, {
        method: hop.method,
        headers,
        body: hop.body,
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'manual',
        signal: context.signal
      })
    } catch (error) {
      if (context.signal.aborted) throw error
      const reported = await readReport()
      if (reported?.location === undefined) throw error
      return {reported, startedAt}
    }
    const reported = await readReport()
    if (response.type !== 'opaqueredirect') return {response, reported, startedAt}
    if (!reported) throw new Error('The browser did not report the address of the redirect. Try again.')
    return {reported, startedAt}
  }

  return context.runWithHeaderRules(
    hop.url, ruleHeaders, startFetch, context.recordSentHeaders,
    {removedHeaders, recordResponse: report.resolve}
  )
}

/** Save the cookies of one response, and return the problem that can make the shown or saved cookies incomplete. */
async function saveHopCookies(
  url: URL,
  reported: ReportedResponse | undefined,
  context: SendContext
): Promise<CookieProblem | undefined> {
  if (!reported) return 'not-reported'
  const values = setCookieValues(reported)
  if (!values.length || !context.cookieJar) return undefined
  try {
    await context.cookieJar.saveResponseCookies(url, values, context.signal)
  } catch {
    return 'not-saved'
  }
  return undefined
}

/** Reject as soon as the signal aborts, even when the work still waits for another request to the same host. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = Promise.withResolvers<never>()
  /** Stop the wait with the reason for the abort. */
  function abort(): void {
    aborted.reject(signal.reason)
  }
  signal.addEventListener('abort', abort, {once: true})
  if (signal.aborted) abort()
  try {
    return await Promise.race([work, aborted.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

/** Return the message for a send that reached its redirect limit. */
function redirectLimitMessage(limit: number, target: string): string {
  const count = limit === 1 ? '1 redirect' : `${limit} redirects`
  return `Stopped after ${count}, the maximum for this request. The next redirect goes to ${target}.`
}

/**
 * Send a request and each redirect that follows it, by the protocol settings of the request.
 * The signal covers the whole chain. A redirect that the browser makes itself, such as an upgrade to https,
 * reaches no server. It keeps the request unchanged on the same server, and it does not count toward maxRedirects.
 * The cookies of each response are saved before the next request, so that request can send them.
 */
async function sendRedirectChain(
  request: HttpRequestPayload,
  firstHop: RedirectHop,
  context: SendContext
): Promise<ChainResult> {
  const options = request.protocol ?? {}
  const limit = options.maxRedirects ?? DEFAULT_REDIRECT_LIMIT
  let hop = firstHop
  let redirectCount = 0
  let internalRedirectCount = 0
  let startedAt: number | undefined
  let cookieProblem: CookieProblem | undefined
  const redirectCookies: RedirectCookies[] = []

  /** Prepare the request to a redirect target, and record the credentials that it leaves out. */
  function followTo(url: URL, status: number): RedirectHop {
    const names = withheldCredentials(hop.url, url, hop.headers, options, request.credentialHeaders)
    context.withheld.push(...withheldHeaders(names, url))
    return nextRedirectHop(hop, url, status, options, names)
  }

  while (true) {
    let result: HopResult
    try {
      const work = sendHop(hop, context)
      result = await untilAborted(work, context.signal)
    } catch (error) {
      if (error instanceof TypeError) throw new Error(connectionFailureMessage(hop.url.href))
      throw error
    }
    startedAt ??= result.startedAt
    const {response, reported} = result
    const problem = await saveHopCookies(hop.url, reported, context)
    cookieProblem ??= problem
    const chainEnd = {response, reported, startedAt, redirectCookies, cookieProblem}
    if (reported?.location === undefined) return {...chainEnd, url: response?.url || hop.url.href}

    const {status, location, isInternal} = reported
    const target = redirectAddress(hop.url, location)
    if (isInternal) {
      if (internalRedirectCount >= DEFAULT_REDIRECT_LIMIT) {
        throw new Error(redirectLimitMessage(DEFAULT_REDIRECT_LIMIT, target))
      }
      internalRedirectCount += 1
      const url = requestableRedirect(target)
      hop = isSameServer(hop.url, url) ? {...hop, url} : followTo(url, status)
      continue
    }
    if (options.followRedirects === false) return {...chainEnd, url: hop.url.href, redirectTarget: target}
    if (redirectCount >= limit) throw new Error(redirectLimitMessage(limit, target))
    redirectCount += 1
    const values = setCookieValues(reported)
    if (values.length) redirectCookies.push({step: redirectCount, status, url: hop.url.href, values})
    const url = requestableRedirect(target)
    hop = followTo(url, status)
  }
}

/** Return the headers to show. fetch() hides Set-Cookie, so its values come from the browser's report. */
function responseHeaders(response: Response | undefined, reported: ReportedResponse | undefined): HeaderPair[] {
  if (!response) return reported?.headers ?? []
  const cookieHeaders = setCookieValues(reported).map((value): HeaderPair => ['set-cookie', value])
  return [...response.headers, ...cookieHeaders]
}

/**
 * Send one request, follow its redirects, and read at most maxBytes of the response body.
 * The body of a redirect is not available, so a send that stops at a redirect has an empty body.
 */
async function sendHttpRequest(
  request: HttpRequestPayload,
  context: SendContext,
  maxBytes: number,
  multipart?: Blob
): Promise<HttpResponsePayload> {
  const url = new URL(request.url)
  const hop: RedirectHop = {method: request.method, url, headers: request.headers, body: multipart ?? request.body}
  const result = await sendRedirectChain(request, hop, context)
  const {response, reported, redirectTarget} = result
  const {bytes, isTruncated} = response
    ? await readLimitedBody(response, maxBytes)
    : {bytes: new Uint8Array(), isTruncated: false}
  const elapsed = performance.now() - result.startedAt
  const isBinary = Boolean(response) && !isTextContentType(response?.headers.get('content-type') ?? null)
  const payload: HttpResponsePayload = {
    status: response?.status ?? reported?.status ?? 0,
    statusText: response?.statusText ?? reported?.statusText ?? '',
    url: result.url,
    headers: responseHeaders(response, reported),
    body: isBinary ? '' : new TextDecoder().decode(bytes),
    size: bytes.byteLength,
    durationMs: Math.round(elapsed),
    skippedHeaders: sortRequestHeaders(request.headers).skippedHeaders,
    isTruncated,
    isBinary
  }
  if (redirectTarget !== undefined) payload.redirectTarget = redirectTarget
  else if (!response) payload.isRedirectWithoutTarget = true
  if (result.redirectCookies.length) payload.redirectCookies = result.redirectCookies
  if (result.cookieProblem) payload.cookieProblem = result.cookieProblem
  if (context.withheld.length) payload.withheldHeaders = context.withheld
  return payload
}

/** Use the default limits when storage cannot return the user's settings. */
function useDefaultSettings(error: unknown): SizeSettings {
  console.error('Could not read settings. The default limits apply.', error)
  return DEFAULT_SETTINGS
}

/** Return the message for a request that got no response from the server. */
function connectionFailureMessage(url: string): string {
  return `Could not connect to ${url}. Check the URL, the server, and your network connection.`
}

/** Convert a fetch() failure into a message that tells the user what to check. */
function describeFailure(error: unknown, url: string, timedOut: boolean): string {
  if (timedOut) return `The request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds.`
  if (error instanceof TypeError) return connectionFailureMessage(url)
  if (error instanceof Error) return error.message
  return 'Could not send the request.'
}

/**
 * Own running requests independently of panel lifetimes, and serialize persistence through the shared store.
 * Requests stop on explicit cancellation or timeout. Closing a panel only detaches its reply port.
 * A request from a private window uses the private cookies and is never saved.
 */
export function createHttpRequestHandlers(
  runWithHeaderRules: HeaderRuleRunner,
  cookieJars: CookieJars
): {
  handleHttpPort: (port: chrome.runtime.Port) => void
  handleControlMessage: (
    message: HttpControlMessage,
    sender: chrome.runtime.MessageSender,
    respond: (result: {error?: string}) => void
  ) => boolean
  cancelPrivateRequests: () => void
} {
  const controllers = new Map<string, AbortController>()
  /** The controllers of running requests from private windows. */
  const privateControllers = new Set<AbortController>()

  /** Stop the running requests of private windows. */
  function cancelPrivateRequests(): void {
    for (const controller of privateControllers) controller.abort()
  }

  /** Cancel running requests by ID or delete a whole history entry from a trusted extension page. */
  function handleControlMessage(
    message: HttpControlMessage,
    sender: chrome.runtime.MessageSender,
    respond: (result: {error?: string}) => void
  ): boolean {
    if (!isExtensionPage(sender) || typeof message?.id !== 'string') return false
    if (message.type === 'cancel-http-request') {
      controllers.get(message.id)?.abort()
      respond({})
      return false
    }
    if (message.type !== 'delete-saved-request') return false

    /** Confirm deletion after the serialized storage operation finishes. */
    function deleted(): void {
      respond({})
    }
    /** Report a failed deletion so the panel keeps the saved item visible. */
    function deletionFailed(): void {
      respond({error: 'Could not delete this saved request. Try again.'})
    }
    void deleteSavedRequest(message.id).then(deleted, deletionFailed)
    return true
  }

  /** Serve one request on a sidebar port and clean up when the request ends. */
  function handleHttpPort(port: chrome.runtime.Port): void {
    if (port.name !== HTTP_REQUEST_PORT) return
    if (!isExtensionPage(port.sender)) {
      port.disconnect()
      return
    }

    const controller = new AbortController()
    let isPortOpen = true
    let timedOut = false
    const parts: BlobPart[] = []
    let started = false

    /** Stop a request that takes longer than the timeout. */
    function abortTimedOutRequest(): void {
      timedOut = true
      controller.abort()
    }
    /** Detach the panel without canceling the background request or its persistence. */
    function handleDisconnect(): void {
      parts.length = 0
      isPortOpen = false
    }

    /** Send the result only if the sidebar still waits for it. */
    function reply(message: HttpResultMessage): void {
      port.onMessage.removeListener(handlePortMessage)
      port.onDisconnect.removeListener(handleDisconnect)
      if (!isPortOpen) return
      isPortOpen = false
      try {
        port.postMessage(message)
        port.disconnect()
      } catch {
        // The panel can close between completion and delivery. Its saved result remains available.
      }
    }

    /** Reset the worker idle timer only while this bounded request is running. */
    function keepRequestAlive(): void {
      void chrome.runtime.getPlatformInfo()
    }

    /** Forget a request that ended, so that it cannot be canceled. */
    function releaseController(id: string): void {
      controllers.delete(id)
      privateControllers.delete(controller)
    }

    /** Save the result in history, and add a message to the result when storage is not available. */
    async function saveResult(id: string, result: HttpResultMessage, historyLimitBytes: number): Promise<void> {
      try {
        const savedResult = historyResult(result, historyLimitBytes)
        await finishSavedRequest(id, savedResult)
      } catch {
        result.storageError = 'Could not save the result. The saved request has no response. Try sending it again.'
        try {
          await finishSavedRequest(id, {type: 'error', message: result.storageError})
        } catch {
          // The live panel still receives the result and warning when storage remains unavailable.
        }
      }
    }

    /**
     * Save a send attempt first, then persist its result even after the panel closes.
     * The panel receives the body up to the maximum response size. History omits a body larger than the history limit.
     * The panel of a private window keeps its own history, so nothing is saved here for it.
     */
    async function runRequest(message: HttpSendMessage, multipart?: Blob): Promise<void> {
      const {isPrivate} = message
      controllers.set(message.id, controller)
      if (isPrivate) privateControllers.add(controller)
      const settings = await loadSettings().catch(useDefaultSettings)
      const maxResponseBytes = megabytesToBytes(settings.maxResponseMb)
      const historyLimitBytes = megabytesToBytes(settings.historyBodyLimitMb)
      try {
        if (!isPrivate) await createSavedRequest(newSavedRequest(message.id, message.editor, message.request))
      } catch {
        releaseController(message.id)
        reply({type: 'error', message: 'Could not save this request. The request was not sent.'})
        return
      }

      let sentHeaders: HeaderPair[] | undefined
      /** Keep the first header list that the browser reports. A redirect reports the next request's headers later. */
      function recordSentHeaders(headers: HeaderPair[]): void {
        sentHeaders ??= headers
      }

      const withheld: WithheldHeaders[] = []
      const timeout = setTimeout(abortTimedOutRequest, REQUEST_TIMEOUT_MS)
      const keepAlive = setInterval(keepRequestAlive, 10000)
      let result: HttpResultMessage
      try {
        const protocol = message.request.protocol
        const context: SendContext = {
          signal: controller.signal,
          runWithHeaderRules,
          recordSentHeaders,
          disabledHeaders: protocol?.disabledHeaders ?? [],
          withheld
        }
        if (!protocol?.disableCookies) context.cookieJar = isPrivate ? cookieJars.private : cookieJars.normal
        const response = await sendHttpRequest(message.request, context, maxResponseBytes, multipart)
        result = {type: 'response', response}
      } catch (error) {
        let errorMessage = describeFailure(error, message.request.url, timedOut)
        if (controller.signal.aborted && !timedOut) errorMessage = 'Request canceled.'
        result = {type: 'error', message: errorMessage}
        if (withheld.length) result.withheldHeaders = withheld
      } finally {
        clearTimeout(timeout)
        clearInterval(keepAlive)
        releaseController(message.id)
      }
      if (sentHeaders) result.sentHeaders = sentHeaders

      if (!isPrivate) await saveResult(message.id, result, historyLimitBytes)
      reply(result)
    }

    /** Assemble one upload per port and reject incomplete bodies before writing history or sending. */
    function handlePortMessage(message: HttpSendMessage | UploadPart): void {
      if (started || !isPortOpen) return
      if (message?.type === 'upload') {
        try {
          parts.push(Uint8Array.fromBase64(message.data))
        } catch {
          reply({type: 'error', message: 'Could not read the uploaded files.'})
        }
        return
      }
      if (message?.type !== 'send') return
      started = true
      const multipart = parts.length ? new Blob(parts) : undefined
      parts.length = 0
      if (multipart?.size !== message.multipartBytes) {
        reply({type: 'error', message: 'The upload was incomplete. Select the files and try again.'})
        return
      }
      void runRequest(message, multipart)
    }

    port.onDisconnect.addListener(handleDisconnect)
    port.onMessage.addListener(handlePortMessage)
  }

  return {handleHttpPort, handleControlMessage, cancelPrivateRequests}
}
