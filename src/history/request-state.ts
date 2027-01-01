/** Persistent editor values and sent requests, including credentials entered by the user. */
import type {RequestEntry} from '../requests/request-types'
import type {ProtocolSettings} from '../requests/protocol-settings'
import type {HttpRequestPayload, HttpResponsePayload, HttpResultMessage} from '../requests/http-messages'

/** Postman examples retain their original response metadata for export. */
export interface SavedExample {
  name: string
  status?: string
  code?: number
  header?: {key: string; value: string}[]
  body?: string
}

/** Every editable value, including disabled rows and credentials for inactive authorization types. */
export interface EditorState {
  name: string
  method: string
  url: string
  params: RequestEntry[]
  headers: RequestEntry[]
  body: string
  bodyType: string
  fields?: RequestEntry[]
  description?: string
  itemDescription?: string
  examples?: SavedExample[]
  /** The request's own protocol settings by Postman name, without inherited ones. Unknown names are kept for export. */
  protocolSettings?: ProtocolSettings
  authType: string
  authValues: Record<string, string>
}

/** The collection request that Save updates. */
export interface CollectionRequestLink {
  collectionId: string
  requestId: string
}

/** A chosen collection or folder for a new request that has not been saved there yet. */
export interface CollectionDestination {
  collectionId: string
  folderId?: string
}

/** Send-only provenance travels with the editor snapshot through the unchanged HTTP runner. */
export interface SentEditorState extends EditorState {
  collectionRequest?: CollectionRequestLink
  collectionDestination?: CollectionDestination
}

/** An editor snapshot, its collection destination, and the saved send whose result the panel displays. */
export interface PanelSnapshot {
  editor: EditorState
  responseId?: string
  collectionRequest?: CollectionRequestLink
  collectionDestination?: CollectionDestination
  /** Origin used only for resolution; a history preview has no collection Save target. */
  historySource?: CollectionRequestLink
}

/** The current draft and an optional history preview that keeps the draft available. */
export interface WorkspaceState {
  draft: PanelSnapshot
  preview?: PanelSnapshot
}

/** One send attempt. A missing result means the background request is still running. */
export interface SavedRequest {
  id: string
  name: string
  sentAt: number
  editor: EditorState
  collectionRequest?: CollectionRequestLink
  /** Resolve an unsaved send from its chosen collection or folder when reopening history. */
  collectionDestination?: CollectionDestination
  request: HttpRequestPayload
  result?: HttpResultMessage
}

/**
 * The short data that the history list shows for one send attempt.
 * state is running while the request has no result, response for an HTTP response, and error for a failed or canceled send.
 * httpStatus is set only when state is response.
 */
export interface HistorySummary {
  id: string
  name: string
  method: string
  url: string
  sentAt: number
  state: 'running' | 'response' | 'error'
  httpStatus?: number
}

/** Make the history list data for a saved send attempt. */
export function summarizeSavedRequest(saved: SavedRequest): HistorySummary {
  const summary: HistorySummary = {
    id: saved.id,
    name: saved.name,
    method: saved.request.method,
    url: saved.request.url,
    sentAt: saved.sentAt,
    state: saved.result?.type ?? 'running'
  }
  if (saved.result?.type === 'response') summary.httpStatus = saved.result.response.status
  return summary
}

/** Return the result to save in history. History keeps a response without its body when the body is too large. */
export function historyResult(result: HttpResultMessage, historyLimitBytes: number): HttpResultMessage {
  if (result.type !== 'response') return result
  const response = result.response
  if (response.isBinary || response.size <= historyLimitBytes) return result
  const responseWithoutBody: HttpResponsePayload = {...response, body: '', isBodyOmitted: true}
  return {...result, response: responseWithoutBody}
}

/** Use an explicit name, the URL hostname, or an empty-editor label if the URL is invalid. */
export function resolveRequestName(name: string, address: string): string {
  const explicitName = name.trim()
  if (explicitName) return explicitName
  try {
    return new URL(address).hostname || 'Untitled request'
  } catch {
    return 'Untitled request'
  }
}

/** Make the history entry of a request that starts now. */
export function newSavedRequest(id: string, editor: SentEditorState, request: HttpRequestPayload): SavedRequest {
  return {id, name: resolveRequestName(editor.name, request.url), sentAt: Date.now(), editor, request}
}
