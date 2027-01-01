/** Messages that the sidebar and the background request runner exchange through a runtime port. */
import type {SentEditorState} from '../history/request-state'
import type {ProtocolOptions} from './protocol-settings'

/** The runtime port name for one HTTP request. The sidebar opens one port for each request. */
export const HTTP_REQUEST_PORT = 'browsercurl.http-request'

/** The longest time in milliseconds that the background script waits for a complete response. */
export const REQUEST_TIMEOUT_MS = 30000

/** One request header as a name and value pair. Pairs keep the order and duplicate names. */
export type HeaderPair = [name: string, value: string]

/** A request for the background script to send. All values are plain data for extension messaging. */
export interface HttpRequestPayload {
  method: string
  url: string
  headers: HeaderPair[]
  body?: string
  /** Protocol settings that change this send. Missing when the request is sent the default way. */
  protocol?: ProtocolOptions
  /** Headers that hold credentials, in addition to Authorization and Cookie. */
  credentialHeaders?: string[]
}

/** Credential headers that a redirect did not send to its target, with lowercase names. */
export interface WithheldHeaders {
  names: string[]
  /** The protocol, host, and port of the target. */
  origin: string
}

/** The Set-Cookie values of one redirect that led to a response. */
export interface RedirectCookies {
  /** The position of the redirect in the chain. The first redirect is 1. */
  step: number
  status: number
  /** The address that answered with the redirect. */
  url: string
  values: string[]
}

/**
 * Why the cookies of a response can be incomplete.
 * Use not-reported when the browser did not report a response in time, so its cookies are unknown.
 * Use not-saved when the browser refused to store the cookies.
 */
export type CookieProblem = 'not-reported' | 'not-saved'

/**
 * A response that the background script read. A text body is decoded as UTF-8.
 * size is the number of body bytes that the background read. For a cut-off body, size is the maximum response size.
 */
export interface HttpResponsePayload {
  status: number
  statusText: string
  url: string
  /** The response headers, including one pair for each Set-Cookie value of this response. */
  headers: HeaderPair[]
  body: string
  size: number
  durationMs: number
  skippedHeaders: string[]
  /** True when the body was larger than the maximum response size. The body then holds only the first part. */
  isTruncated: boolean
  /** True when the Content-Type is not a text type. The body is then empty. */
  isBinary: boolean
  /** True only in history, when history did not save the body because the body was larger than the history limit. */
  isBodyOmitted?: boolean
  /** The address of a redirect that the request did not follow. The browser does not provide the redirect's body. */
  redirectTarget?: string
  /** True for a redirect status without a Location header. The browser does not provide the body of this response. */
  isRedirectWithoutTarget?: boolean
  /** One entry for each followed redirect that set cookies. */
  redirectCookies?: RedirectCookies[]
  /** Set only when the cookies of the response or of a redirect can be incomplete. */
  cookieProblem?: CookieProblem
  /** One entry for each redirect that left out credential headers. Missing when every redirect sent them all. */
  withheldHeaders?: WithheldHeaders[]
}

/** A temporary Base64 part of one upload, delivered in order before its send message. */
export interface UploadPart {
  type: 'upload'
  data: string
}

/** Start one HTTP request after checking the expected length of any uploaded body. */
export interface HttpSendMessage {
  multipartBytes?: number
  type: 'send'
  id: string
  editor: SentEditorState
  request: HttpRequestPayload
  /** True for a private window. The background then uses the private cookies and saves no history. */
  isPrivate: boolean
}

/**
 * Use cancel-http-request to stop a running request by ID after a panel reopens.
 * Use delete-saved-request to remove a complete request and response from history.
 */
export type HttpControlMessage =
  | {type: 'cancel-http-request'; id: string}
  | {type: 'delete-saved-request'; id: string}

/**
 * Use response for a complete HTTP response, and error for a failed or canceled send.
 * storageError reports a result that the background could not persist.
 * sentHeaders holds the request headers that the browser reported as sent, with lowercase names.
 * It is missing when the browser reported none, such as for a request that failed before it was sent.
 * withheldHeaders of an error names the credential headers that redirects left out before the failure.
 */
export type HttpResultMessage =
  | {type: 'response'; response: HttpResponsePayload; storageError?: string; sentHeaders?: HeaderPair[]}
  | {
    type: 'error'
    message: string
    storageError?: string
    sentHeaders?: HeaderPair[]
    withheldHeaders?: WithheldHeaders[]
  }
