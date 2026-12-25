/**
 * Send HTTP requests for the sidebar from the background context.
 * The extension has host access, so the browser does not apply CORS checks to these requests.
 */
import {sortRequestHeaders} from './locked-headers.ts'
import type {HeaderRuleRunner, SentHeadersRecorder} from './header-rules'
import {HTTP_REQUEST_PORT, REQUEST_TIMEOUT_MS} from './http-messages.ts'
import {createSavedRequest, deleteSavedRequest, finishSavedRequest} from '../history/request-store.ts'
import {
  DEFAULT_REDIRECT_LIMIT, needsOwnRedirects, nextRedirectHop, redirectAddress, requestableRedirect, withheldCredentials,
  withheldHeaders
} from './redirects.ts'
import type {RedirectHop, ReportedRedirect} from './redirects'
import {resolveRequestName} from '../history/request-state.ts'
import {DEFAULT_SETTINGS, loadSettings, megabytesToBytes} from '../settings/settings.ts'
import type {SizeSettings} from '../settings/settings.ts'
import type {
  HeaderPair,
  HttpRequestPayload,
  HttpResponsePayload,
  HttpResultMessage,
  HttpSendMessage,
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

/** The longest wait, in milliseconds, for the browser to report a redirect or a failure after fetch() ends. */
const REDIRECT_REPORT_WAIT_MS = 1000

/** The parts of a send that every request in a chain of redirects shares. */
interface SendContext {
  signal: AbortSignal
  runWithHeaderRules: HeaderRuleRunner
  recordSentHeaders: SentHeadersRecorder
  /** Lowercase names of the automatic headers to leave out. */
  disabledHeaders: string[]
}

/** The end of one request: the server's response, or a redirect that fetch() did not follow. */
interface HopResult {
  response?: Response
  redirect?: ReportedRedirect
  startedAt: number
}

/** The end of the whole send. redirectTarget is set when the send stopped at a redirect. */
interface ChainResult extends HopResult {
  url: string
  redirectTarget?: string
  withheld: WithheldHeaders[]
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

/**
 * Send one request with the locked headers applied.
 * With manual redirects, a redirect ends the request and the result holds what the browser reported about it.
 */
function sendHop(hop: RedirectHop, context: SendContext, redirectMode: 'follow' | 'manual'): Promise<HopResult> {
  const {fetchHeaders, ruleHeaders} = sortRequestHeaders(hop.headers)
  const enteredHeaders = [...fetchHeaders, ...ruleHeaders]
  const removedHeaders = automaticHeadersToRemove(context.disabledHeaders, enteredHeaders)
  const reportedRedirect = Promise.withResolvers<ReportedRedirect | undefined>()

  /** Return the reported redirect after fetch() ended without a readable response. */
  function readRedirect(): Promise<ReportedRedirect | undefined> {
    return waitUpTo(reportedRedirect.promise, REDIRECT_REPORT_WAIT_MS)
  }

  /** Start fetch() after the rule is active. The rule stays active until the response headers arrive. */
  async function startFetch(markerHeaders: HeaderPair[]): Promise<HopResult> {
    const headers = new Headers(fetchHeaders)
    for (const [name, value] of markerHeaders) headers.set(name, value)
    const startedAt = performance.now()
    try {
      const response = await fetch(hop.url, {
        method: hop.method,
        headers,
        body: hop.body,
        credentials: 'omit',
        cache: 'no-store',
        redirect: redirectMode,
        signal: context.signal
      })
      if (response.type !== 'opaqueredirect') return {response, startedAt}
    } catch (error) {
      if (redirectMode === 'follow' || context.signal.aborted) throw error
      const redirect = await readRedirect()
      if (!redirect) throw error
      return {redirect, startedAt}
    }
    const redirect = await readRedirect()
    if (!redirect) throw new Error('The browser did not report the address of the redirect. Try again.')
    return {redirect, startedAt}
  }

  return context.runWithHeaderRules(
    hop.url, ruleHeaders, startFetch, context.recordSentHeaders,
    {removedHeaders, recordRedirect: reportedRedirect.resolve}
  )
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
 * reaches no server, so it does not count and keeps every header on the same host.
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
  let startedAt: number | undefined
  const withheld: WithheldHeaders[] = []

  /** Prepare the request to a redirect target, and record the credentials that it leaves out. */
  function followTo(url: URL, status: number): RedirectHop {
    const names = withheldCredentials(hop.url, url, hop.headers, options, request.credentialHeaders)
    withheld.push(...withheldHeaders(names, url))
    return nextRedirectHop(hop, url, status, options, names)
  }

  while (true) {
    let result: HopResult
    try {
      const work = sendHop(hop, context, 'manual')
      result = await untilAborted(work, context.signal)
    } catch (error) {
      if (error instanceof TypeError) throw new Error(connectionFailureMessage(hop.url.href))
      throw error
    }
    startedAt ??= result.startedAt
    const {response, redirect} = result
    if (!redirect) return {response, startedAt, url: response?.url ?? hop.url.href, withheld}

    const target = redirectAddress(hop.url, redirect.location)
    if (redirect.isInternal) {
      const url = requestableRedirect(target)
      const isSameHost = url.hostname === hop.url.hostname
      hop = isSameHost ? {...hop, url} : followTo(url, redirect.status)
      continue
    }
    if (options.followRedirects === false) {
      return {redirect, startedAt, url: hop.url.href, redirectTarget: target, withheld}
    }
    if (redirectCount >= limit) throw new Error(redirectLimitMessage(limit, target))
    redirectCount += 1
    const url = requestableRedirect(target)
    hop = followTo(url, redirect.status)
  }
}

/**
 * Send a request and let the browser follow its redirects.
 * The browser reports only the final address, so withheld compares that address with the first one.
 */
async function sendWithBrowserRedirects(
  request: HttpRequestPayload,
  hop: RedirectHop,
  context: SendContext
): Promise<ChainResult> {
  const result = await sendHop(hop, context, 'follow')
  const url = result.response?.url || request.url
  const finalUrl = new URL(url)
  const names = withheldCredentials(hop.url, finalUrl, hop.headers)
  return {...result, url, withheld: withheldHeaders(names, finalUrl)}
}

/**
 * Send one request, follow its redirects, and read at most maxBytes of the response body.
 * The browser follows redirects itself unless the settings or headers of the request need another behavior.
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
  const result: ChainResult = needsOwnRedirects(request)
    ? await sendRedirectChain(request, hop, context)
    : await sendWithBrowserRedirects(request, hop, context)
  const {response, redirect, redirectTarget} = result
  const {bytes, isTruncated} = response
    ? await readLimitedBody(response, maxBytes)
    : {bytes: new Uint8Array(), isTruncated: false}
  const elapsed = performance.now() - result.startedAt
  const headers: HeaderPair[] = response ? [...response.headers] : redirect?.headers ?? []
  const isBinary = Boolean(response) && !isTextContentType(response?.headers.get('content-type') ?? null)
  const payload: HttpResponsePayload = {
    status: response?.status ?? redirect?.status ?? 0,
    statusText: response?.statusText ?? redirect?.statusText ?? '',
    url: response?.url ?? result.url,
    headers,
    body: isBinary ? '' : new TextDecoder().decode(bytes),
    size: bytes.byteLength,
    durationMs: Math.round(elapsed),
    skippedHeaders: sortRequestHeaders(request.headers).skippedHeaders,
    isTruncated,
    isBinary
  }
  if (redirectTarget !== undefined) payload.redirectTarget = redirectTarget
  if (result.withheld.length) payload.withheldHeaders = result.withheld
  return payload
}

/** Return the result to save in history. History keeps a response without its body when the body is too large. */
function historyResult(result: HttpResultMessage, historyLimitBytes: number): HttpResultMessage {
  if (result.type !== 'response') return result
  const response = result.response
  if (response.isBinary || response.size <= historyLimitBytes) return result
  const responseWithoutBody: HttpResponsePayload = {...response, body: '', isBodyOmitted: true}
  return {...result, response: responseWithoutBody}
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

/** Return true only for messages from extension pages, such as the sidebar. */
function isExtensionPage(sender: chrome.runtime.MessageSender | undefined): boolean {
  const extensionRoot = chrome.runtime.getURL('')
  const senderUrl = sender?.url ?? ''
  return sender?.id === chrome.runtime.id && senderUrl.startsWith(extensionRoot)
}

/**
 * Own running requests independently of panel lifetimes, and serialize persistence through the shared store.
 * Requests stop on explicit cancellation or timeout. Closing a panel only detaches its reply port.
 */
export function createHttpRequestHandlers(
  runWithHeaderRules: HeaderRuleRunner
): {
  handleHttpPort: (port: chrome.runtime.Port) => void
  handleControlMessage: (
    message: HttpControlMessage,
    sender: chrome.runtime.MessageSender,
    respond: (result: {error?: string}) => void
  ) => boolean
} {
  const controllers = new Map<string, AbortController>()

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

    /**
     * Save a send attempt first, then persist its result even after the panel closes.
     * The panel receives the body up to the maximum response size. History omits a body larger than the history limit.
     */
    async function runRequest(message: HttpSendMessage, multipart?: Blob): Promise<void> {
      controllers.set(message.id, controller)
      const settings = await loadSettings().catch(useDefaultSettings)
      const maxResponseBytes = megabytesToBytes(settings.maxResponseMb)
      const historyLimitBytes = megabytesToBytes(settings.historyBodyLimitMb)
      try {
        await createSavedRequest({
          id: message.id,
          name: resolveRequestName(message.editor.name, message.request.url),
          sentAt: Date.now(),
          editor: message.editor,
          request: message.request
        })
      } catch {
        controllers.delete(message.id)
        reply({type: 'error', message: 'Could not save this request. The request was not sent.'})
        return
      }

      let sentHeaders: HeaderPair[] | undefined
      /** Keep the first header list that the browser reports. A redirect reports the next request's headers later. */
      function recordSentHeaders(headers: HeaderPair[]): void {
        sentHeaders ??= headers
      }

      const timeout = setTimeout(abortTimedOutRequest, REQUEST_TIMEOUT_MS)
      const keepAlive = setInterval(keepRequestAlive, 10000)
      let result: HttpResultMessage
      try {
        const context: SendContext = {
          signal: controller.signal,
          runWithHeaderRules,
          recordSentHeaders,
          disabledHeaders: message.request.protocol?.disabledHeaders ?? []
        }
        const response = await sendHttpRequest(message.request, context, maxResponseBytes, multipart)
        result = {type: 'response', response}
      } catch (error) {
        let errorMessage = describeFailure(error, message.request.url, timedOut)
        if (controller.signal.aborted && !timedOut) errorMessage = 'Request canceled.'
        result = {type: 'error', message: errorMessage}
      } finally {
        clearTimeout(timeout)
        clearInterval(keepAlive)
        controllers.delete(message.id)
      }
      if (sentHeaders) result.sentHeaders = sentHeaders

      try {
        const savedResult = historyResult(result, historyLimitBytes)
        await finishSavedRequest(message.id, savedResult)
      } catch {
        result.storageError = 'Could not save the result. The saved request has no response. Try sending it again.'
        try {
          await finishSavedRequest(message.id, {type: 'error', message: result.storageError})
        } catch {
          // The live panel still receives the result and warning when storage remains unavailable.
        }
      }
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

  return {handleHttpPort, handleControlMessage}
}
