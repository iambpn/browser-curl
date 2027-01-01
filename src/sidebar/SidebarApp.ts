/** The sidebar's request editor and response viewer. */
import {RequestDocs} from './RequestDocs'
import {ProtocolSettingsPanel} from './ProtocolSettingsPanel'
import {CookiesPanel} from './CookiesPanel'
import {controlSavedRequest, sendThroughBackground} from '../requests/background-client'
import type {CurlImport} from '../requests/curl-import'
import {buildRequest, isContentTypeOff} from '../requests/request'
import {readProtocolOptions, resolveProtocolSettings} from '../requests/protocol-settings'
import type {ProtocolLevel} from '../requests/protocol-settings'
import {formatRequestLog} from '../requests/request-log'
import {editorQueryParameter, editorUrlParts, readEditorQuery} from '../requests/editor-url'
import {formatRedirectCookies} from '../responses/cookie-headers'
import {formatResponse, formatSize} from '../responses/format-response'
import type {RequestAuthorization, RequestDraft, RequestEntry} from '../requests/request-types'
import {loadResponseHeight, saveResponseHeight} from '../responses/response-height'
import type {HeaderPair, HttpRequestPayload, HttpResponsePayload, WithheldHeaders} from '../requests/http-messages'
import type {HttpResultMessage} from '../requests/http-messages'
import {
  HISTORY_INDEX_KEY, HISTORY_KEY_PREFIX, createSavedRequest, deleteSavedRequest, finishSavedRequest,
  listHistorySummaries, loadSavedRequest, loadWorkspace, saveWorkspace
} from '../history/request-store'
import {DEFAULT_SETTINGS, loadSettings, megabytesToBytes} from '../settings/settings'
import {createMemoryArea} from '../shared/memory-area'
import type {StorageChanges} from '../shared/memory-area'
import {isPrivateWindow} from '../shared/private-windows'
import {localArea} from '../shared/storage'
import {CollectionsPanel} from './CollectionsPanel'
import {EnvAutocomplete} from './EnvAutocomplete'
import {JsonBodyEditor} from './JsonBodyEditor'
import {isJsonText, jsonNodes} from '../shared/json-highlight'
import {requestEnvSuggestions} from '../env/suggestions'
import type {EnvSuggestion} from '../env/suggestions'
import {COLLECTION_KEY_PREFIX, chooseCollectionEnv, findCollectionLevel, findCollectionRequest, inheritedProtocolLevels, loadCollection} from '../collections/collection-store'
import {requestDiskSync} from '../collections/disk-sync'
import {collectionEnvs, destinationEnvChain, pickerOptions, requestEnvChain, resolveEditor} from '../env/env'
import {historyResult, newSavedRequest, resolveRequestName} from '../history/request-state'
import type {CollectionDestination, CollectionRequestLink, EditorState, HistorySummary, PanelSnapshot, SavedRequest, SentEditorState} from '../history/request-state'

/** Milliseconds to wait after the last keystroke before the panel saves the draft. */
const DRAFT_SAVE_DELAY_MS = 300

/** Text that starts with the curl program name, such as `curl https://…` or `curl.exe -X POST …`. */
const CURL_COMMAND_PATTERN = /^\s*curl(?:\.exe)?\s/i

/** The IDs of every Authorization tab field. Undo restores all of them, not only the selected type. */
const AUTH_FIELD_IDS = [
  'bearer-token',
  'basic-username',
  'basic-password',
  'api-key-name',
  'api-key-value',
  'api-key-location',
  'custom-authorization'
]

/** Return true when pasted or entered text is a cURL command and not a URL. */
function isCurlCommand(text: string): boolean {
  return CURL_COMMAND_PATTERN.test(text)
}

/** Read the Authorization tab fields that store the given authorization. */
function authorizationFieldValues(authorization: RequestAuthorization): Record<string, string> {
  switch (authorization.type) {
    case 'bearer':
      return {'bearer-token': authorization.token}
    case 'basic':
      return {'basic-username': authorization.username, 'basic-password': authorization.password}
    case 'api-key':
      return {
        'api-key-name': authorization.key,
        'api-key-value': authorization.value,
        'api-key-location': authorization.location
      }
    case 'custom':
      return {'custom-authorization': authorization.value}
    default:
      return {}
  }
}

/** Convert imported request values into a full editor snapshot with empty unused auth fields. */
function editorStateFromDraft(draft: RequestDraft): EditorState {
  const authValues: Record<string, string> = {'api-key-location': 'header'}
  for (const id of AUTH_FIELD_IDS) authValues[id] ??= ''
  const importedValues = authorizationFieldValues(draft.authorization)
  Object.assign(authValues, importedValues)
  return {
    name: '',
    method: draft.method,
    url: draft.url,
    params: draft.params,
    headers: draft.headers,
    body: draft.body,
    bodyType: draft.bodyType,
    authType: draft.authorization.type,
    authValues
  }
}

/**
 * Encode a multipart body for the JSON port. History receives only a readable field list.
 * The payload gets the multipart Content-Type, unless the request turns that header off.
 */
async function prepareMultipart(form: FormData, payload: HttpRequestPayload): Promise<Uint8Array> {
  const response = new Response(form)
  const contentType = response.headers.get('content-type')!
  if (!isContentTypeOff(payload.protocol)) payload.headers.push(['content-type', contentType])
  const lines = []
  for (const [key, value] of form) {
    const display = typeof value === 'string' ? value : value.name
    lines.push(`${key} = ${display}`)
  }
  payload.body = lines.join('\n')
  return response.bytes()
}

/**
 * Convert the built fetch() values into plain data for the background script.
 * The payload names an API key header, because redirects to another host must not repeat it.
 */
function toPayload(request: {url: URL; init: RequestInit}, draft: RequestDraft): HttpRequestPayload {
  const headers: HeaderPair[] = []
  const requestHeaders = request.init.headers as Headers
  for (const [name, value] of requestHeaders) headers.push([name, value])
  const body = typeof request.init.body === 'string' ? request.init.body : undefined
  const payload: HttpRequestPayload = {method: request.init.method ?? 'GET', url: request.url.href, headers, body}
  if (draft.protocol) payload.protocol = draft.protocol
  const {authorization} = draft
  if (authorization.type === 'api-key' && authorization.location === 'header') {
    payload.credentialHeaders = [authorization.key.trim()]
  }
  return payload
}

/** Show a lowercase header name in its usual form, such as Content-Length for content-length. */
function displayHeaderName(name: string): string {
  const words = name.split('-')
  const capitalized = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
  return capitalized.join('-')
}

/** Explain which credential headers a redirect did not send, and to which address. */
function withheldHeadersNote({names, origin}: WithheldHeaders): string {
  const displayNames = names.map((name) => name === 'cookie' ? 'Typed Cookie' : displayHeaderName(name))
  const list = new Intl.ListFormat('en').format(displayNames)
  const verb = names.length === 1 ? 'was' : 'were'
  return `${list} ${verb} not sent to ${origin}, because the redirect changed the host, port, or protocol.`
}

/** Keep the first line of a parser error. Later lines point at the command text with ^ marks. */
function firstLine(text: string): string {
  const [line] = text.split('\n')
  return line.trim()
}

/** Report whether an HTTP status means success. Every other status shows as an error. */
function isSuccessStatus(status = 0): boolean {
  return status >= 200 && status < 300
}

/** Return the history status text: Running, the HTTP status, or Failed. */
function historyStatusLabel(summary: HistorySummary): string {
  if (summary.state === 'running') return 'Running'
  if (summary.state === 'error') return 'Failed'
  return String(summary.httpStatus ?? '')
}

/** Return the media type of a response, such as application/json, or an empty string. */
function responseMediaType(response: HttpResponsePayload): string {
  let contentType = ''
  for (const [name, value] of response.headers) {
    if (name.toLowerCase() === 'content-type') contentType = value
  }
  const [mediaType] = contentType.split(';')
  return mediaType.trim()
}

/** Return the text that replaces a body that the panel does not have, or undefined when the panel shows the body. */
function bodyPlaceholder(response: HttpResponsePayload): string | undefined {
  const size = formatSize(response.size)
  if (response.isBinary) {
    const mediaType = responseMediaType(response)
    return `(binary body not shown: ${size} of ${mediaType})`
  }
  const isRedirect = response.redirectTarget !== undefined || response.isRedirectWithoutTarget
  if (isRedirect) return '(body not available: the browser does not provide the body of a redirect)'
  if (response.isBodyOmitted) {
    return `(body not saved in history: ${size} is larger than the history size limit in Settings)`
  }
  if (!response.body) return '(empty body)'
  return undefined
}

/** Find a required element in the sidebar template. */
function element<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector)
  if (!node) throw new Error(`Missing sidebar element: ${selector}`)
  return node
}

/** Manage the request editor, persistent workspace, history, and response display. */
class SidebarApp {
  private form = element<HTMLFormElement>('#request-form')
  private envAutocomplete: EnvAutocomplete
  private url = element<HTMLInputElement>('#request-url')
  private method = element<HTMLSelectElement>('#request-method')
  private send = element<HTMLButtonElement>('#send-request')
  private docs = new RequestDocs(() => this.persistWorkspace())
  private settings = new ProtocolSettingsPanel(() => this.persistWorkspace())
  private body = element<HTMLTextAreaElement>('#request-body')
  private bodyType = element<HTMLSelectElement>('#body-type')
  private bodyColors = new JsonBodyEditor(this.body, () => this.bodyType.value === 'json')
  private authType = element<HTMLSelectElement>('#auth-type')
  private nameButton = element<HTMLButtonElement>('#request-name')
  private nameInput = element<HTMLInputElement>('#request-name-input')
  private requestName = ''
  private historyDialog = element<HTMLDialogElement>('#history-dialog')
  private historyList = element('#history-list')
  private historyEmpty = element('#history-empty')
  private historyError = element('#history-error')
  private root = element('#root')
  private storageError = element('#storage-error')
  private backToDraftButton = element<HTMLButtonElement>('#back-to-draft')
  private workspaceStatus = element('#workspace-status')
  private workspaceStatusLabel = element('#workspace-status-label')
  private emptyTitle = element('#empty-title')
  private emptyDescription = element('#empty-description')
  /** True when this panel belongs to a private window. restoreWorkspace sets it before the editor is enabled. */
  private isPrivate = false
  /** The storage of the draft and the history. A private window keeps them in the memory of this panel. */
  private storage = localArea
  private responseHeadersPanel = element<HTMLPreElement>('#response-headers-panel')
  /** The Request tab's text panel, which shows the sent request for the displayed response or failure. */
  private responseRequestPanel = element<HTMLPreElement>('#response-request-panel')
  /** The Body tab button. It is hidden for a failed send, because no response body exists. */
  private responseBodyTab = element<HTMLButtonElement>('#response-body-tab')
  /** The Headers tab button. It is hidden for a failed send, because no response headers exist. */
  private responseHeadersTab = element<HTMLButtonElement>('#response-headers-tab')
  private authFields = new Map<string, HTMLInputElement | HTMLSelectElement>()
  /** IDs of requests that this panel sent. The panel shows their results from the request port, not from storage. */
  private sentRequestIds = new Set<string>()
  private draftSaveTimer: ReturnType<typeof setTimeout> | undefined
  private draftBeforeHistory: PanelSnapshot | undefined
  private collectionRequest: CollectionRequestLink | undefined
  private collectionDestination: CollectionDestination | undefined
  private historySource: CollectionRequestLink | undefined
  private preparingSend = false
  private editorRevision = 0
  private collectionHeadingRevision = 0
  private inheritedSettingsRevision = 0
  private responseId: string | undefined
  private responseRevision = 0
  private runningId: string | undefined
  private historyRefresh = 0
  private restoringWorkspace = true
  private canPersistWorkspace = false
  private disposed = false
  private responseSection = element('#response-section')
  private responseResizer = element('#response-resizer')
  private preferredResponseHeight = loadResponseHeight()
  private resizeStart: {pointerId: number; y: number; height: number} | undefined
  private error = element('#request-error')
  private responseContent = element<HTMLPreElement>('#response-content')
  private responseEmpty = element('#response-empty')
  private responseTools = element('#response-tools')
  private responseStats = element('#response-stats')
  private responseFormat = element<HTMLSelectElement>('#response-format')
  private copy = element<HTMLButtonElement>('#copy-response')
  private copyLabel = element('#copy-response-label')
  private responseNote = element('#response-note')
  private importNotice = element('#import-notice')
  private importSummary = element('#import-summary')
  private importWarnings = element<HTMLUListElement>('#import-warnings')
  private undoImport = element<HTMLButtonElement>('#undo-import')
  private stateBeforeImport: EditorState | undefined
  private response: HttpResponsePayload | undefined
  private responseBody = ''
  private prettyBody: string | undefined
  private responseHeaders = ''
  /** The Request tab text for the displayed response: what was sent, including the browser's User-Agent. */
  private requestLog = ''
  private responseTab = 'body'
  private lastUrlSearch = ''

  /** Restore the panel layout and connect request, naming, authorization, and resize events. */
  constructor() {
    this.envAutocomplete = new EnvAutocomplete(this.form, this.loadEnvSuggestions)
    for (const id of AUTH_FIELD_IDS) {
      this.authFields.set(id, element<HTMLInputElement | HTMLSelectElement>(`#${id}`))
    }
    this.addRow('params')
    this.addRow('headers')
    this.addRow('fields')
    this.form.addEventListener('submit', this.sendRequest)
    this.send.addEventListener('click', this.handleSendClick)
    this.url.addEventListener('input', this.readUrlParameters)
    this.url.addEventListener('paste', this.handleUrlPaste)
    this.undoImport.addEventListener('click', this.undoCurlImport)
    element('#dismiss-import').addEventListener('click', this.hideImportNotice)
    this.method.addEventListener('change', this.updateMethod)
    this.bodyType.addEventListener('change', this.updateBodyFormat)
    this.form.addEventListener('input', this.handleRowInput)
    this.form.addEventListener('click', this.handleEditorClick)
    this.form.addEventListener('keydown', this.handleTabKey)
    this.root.addEventListener('input', this.scheduleDraftSave)
    this.root.addEventListener('change', this.persistEditorChange)
    element('#show-history').addEventListener('click', this.showHistory)
    element('#open-settings').addEventListener('click', this.openSettings)
    element('#close-history').addEventListener('click', this.closeHistory)
    this.historyList.addEventListener('click', this.handleHistoryClick)
    this.backToDraftButton.addEventListener('click', this.backToDraft)
    element('#clear-request').addEventListener('click', this.clearRequest)
    chrome.storage.onChanged.addListener(this.handleStorageChange)
    element('#response-tabs').addEventListener('click', this.handleResponseTab)
    element('#response-tabs').addEventListener('keydown', this.handleTabKey)
    this.responseFormat.addEventListener('change', this.renderResponseBody)
    this.copy.addEventListener('click', this.copyResponse)
    this.authType.addEventListener('change', this.updateAuthorization)
    this.nameButton.addEventListener('click', this.startRenaming)
    this.nameInput.addEventListener('blur', this.finishRenaming)
    this.nameInput.addEventListener('keydown', this.handleNameKey)
    this.responseResizer.addEventListener('pointerdown', this.startResponseResize)
    this.responseResizer.addEventListener('pointermove', this.moveResponseResize)
    this.responseResizer.addEventListener('pointerup', this.finishResponseResize)
    this.responseResizer.addEventListener('pointercancel', this.finishResponseResize)
    this.responseResizer.addEventListener('lostpointercapture', this.finishResponseResize)
    this.responseResizer.addEventListener('keydown', this.handleResponseResizeKey)
    window.addEventListener('resize', this.fitResponse)
    document.addEventListener('keydown', this.handleShortcut)
    window.addEventListener('pagehide', this.dispose, {once: true})
    this.updateMethod()
    this.updateAuthorization()
    this.fitResponse()
    new CollectionsPanel(
      () => this.readEditorState(), this.openCollectionRequest,
      () => this.collectionRequest, this.linkCollectionRequest, () => this.editorRevision,
      this.readCollectionDestination, this.startNewRequest
    )
    new CookiesPanel(() => this.isPrivate)
    element<HTMLSelectElement>('#env-picker').addEventListener('change', this.chooseEnv)
    void this.restoreWorkspace()
    void requestDiskSync().catch(this.reportDiskSyncFailure)
  }

  /** Restore the last editor and response before enabling input, so startup cannot overwrite a newer draft. */
  private async restoreWorkspace(): Promise<void> {
    this.root.inert = true
    try {
      await this.selectStorage()
      const workspace = await loadWorkspace(this.storage)
      this.canPersistWorkspace = true
      if (workspace) {
        this.draftBeforeHistory = workspace.preview ? workspace.draft : undefined
        const snapshot = workspace.preview ?? workspace.draft
        this.applyEditorState(snapshot.editor)
        this.collectionRequest = snapshot.collectionRequest
        this.collectionDestination = snapshot.collectionDestination
        this.historySource = snapshot.historySource
        void this.updateCollectionHeading()
        this.responseId = snapshot.responseId
        await this.restoreResponse()
      }
    } catch {
      const message = this.canPersistWorkspace
        ? 'Could not restore the saved response. Reopen the panel to try again.'
        : 'Could not restore the saved draft. New edits are not saved. Reopen the panel, or select Clear to start over.'
      this.showStorageError(message)
    } finally {
      this.restoringWorkspace = false
      this.root.inert = false
      this.updateRequestName()
      this.updateWorkspaceLabel()
    }
  }

  /**
   * Keep the draft and the history of a private window in the memory of this panel, so they are gone when it closes.
   * A window of unknown type counts as private, so that private data never reaches the disk.
   */
  private async selectStorage(): Promise<void> {
    try {
      if (!await isPrivateWindow()) return
    } catch {
      this.showStorageError('Could not check for a private window. Your draft and history are deleted when this panel closes.')
    }
    this.isPrivate = true
    this.storage = createMemoryArea(this.handleHistoryChange)
    element('#history-description').textContent = 'Sent requests from this private window. They are deleted when you close this panel.'
  }

  /** Read the current editor and the response reference without copying response bodies into the draft. */
  private readPanelSnapshot(): PanelSnapshot {
    return {
      editor: this.readEditorState(), responseId: this.responseId,
      collectionRequest: this.collectionRequest, collectionDestination: this.collectionDestination, historySource: this.historySource
    }
  }

  /** Save the editor now and cancel a pending delayed save. Background request completion stores responses separately. */
  private persistWorkspace = (): void => {
    clearTimeout(this.draftSaveTimer)
    this.draftSaveTimer = undefined
    if (this.restoringWorkspace || !this.canPersistWorkspace) return
    const current = this.readPanelSnapshot()
    const workspace = this.draftBeforeHistory
      ? {draft: this.draftBeforeHistory, preview: current}
      : {draft: current}
    void saveWorkspace(workspace, this.storage).catch(this.reportDraftFailure)
  }

  /** Save the editor now after a committed change, such as a selected option or a field that lost focus. */
  private persistEditorChange = (): void => {
    this.updateRequestName()
    this.persistWorkspace()
  }

  /** Save the editor after typing pauses, so the panel does not write the whole draft on each keystroke. */
  private scheduleDraftSave = (): void => {
    this.updateRequestName()
    clearTimeout(this.draftSaveTimer)
    this.draftSaveTimer = setTimeout(this.persistWorkspace, DRAFT_SAVE_DELAY_MS)
  }

  /** Open the extension options page, where the user can change the size limits. */
  private openSettings = (): void => {
    /** Report a browser failure to open the options page. */
    const reportOpenFailure = (): void => {
      if (chrome.runtime.lastError) this.showStorageError('Could not open Settings. Try again.')
    }
    chrome.runtime.openOptionsPage(reportOpenFailure)
  }

  /** Report a failed draft write without hiding a network result or clearing entered values. */
  private reportDraftFailure = (): void => {
    this.showStorageError('Could not save the draft. Keep this panel open and try editing it again.')
  }

  /** Show persistence failures separately from request failures. */
  private showStorageError(message: string): void {
    this.storageError.textContent = message
    this.storageError.hidden = false
  }

  /** Restore the saved response or running state without changing the editor. */
  private async restoreResponse(): Promise<void> {
    const id = this.responseId
    this.resetResponse()
    if (!id) return
    const revision = this.responseRevision
    const saved = await loadSavedRequest(id, this.storage)
    if (this.responseId !== id || this.responseRevision !== revision) return
    if (!saved) {
      this.responseId = undefined
      return
    }
    this.showSavedResult(saved)
  }

  /** Show an attempt's result, or its visible running state until storage reports completion. */
  private showSavedResult(saved: SavedRequest): void {
    if (!saved.result) {
      this.runningId = saved.id
      this.setLoading(true)
    } else {
      this.runningId = undefined
      this.setLoading(false)
      this.showResult(saved.result, saved.request)
    }
    this.updateWorkspaceLabel()
  }

  /**
   * Display response text or a saved failure using the same view as a newly sent request.
   * request is the sent request that the Request tab describes. A failure shows only the Request tab.
   */
  private showResult(result: HttpResultMessage, request: HttpRequestPayload): void {
    if (result.type === 'response') {
      const response = result.response
      this.response = response
      this.docs.setResponse(response)
      this.responseBody = response.body
      this.prettyBody = undefined
      const headers: string[] = []
      for (const [key, value] of response.headers) headers.push(`${key}: ${value}`)
      const redirectCookies = formatRedirectCookies(response.redirectCookies)
      if (redirectCookies) headers.push('', redirectCookies)
      this.responseHeaders = headers.join('\n')
      this.renderResponseStats(response)
      this.showResponseNotes(response)
      this.responseStats.hidden = false
      this.responseEmpty.hidden = true
      this.responseTools.hidden = false
      this.responseHeadersPanel.textContent = this.responseHeaders || '(no response headers)'
      this.showRequestLog(request, result.sentHeaders)
      this.renderResponseBody()
      this.showResponseTab()
    } else {
      this.resetResponse()
      this.showError(result.message)
      const withheldNotes = result.withheldHeaders?.map(withheldHeadersNote) ?? []
      this.responseNote.textContent = ['No response received.', ...withheldNotes].join(' ')
      this.responseNote.hidden = false
      this.responseEmpty.hidden = true
      this.responseTools.hidden = false
      this.showRequestLog(request, result.sentHeaders)
      this.showResponseTab()
    }
    if (result.storageError) this.showStorageError(result.storageError)
  }

  /**
   * Describe the sent request in the Request tab.
   * sentHeaders are the headers that the browser reported as sent. Without them, the tab shows the editor headers
   * and the browser's User-Agent.
   */
  private showRequestLog(request: HttpRequestPayload, sentHeaders: HeaderPair[] | undefined): void {
    this.requestLog = formatRequestLog(request, navigator.userAgent, sentHeaders)
    this.responseRequestPanel.textContent = this.requestLog
  }

  /** Clear response data, loading indicators, and old errors without touching the editor or history. */
  private resetResponse(): void {
    this.runningId = undefined
    this.setLoading(false)
    this.response = undefined
    this.docs.setResponse()
    this.responseBody = ''
    this.prettyBody = undefined
    this.responseHeaders = ''
    this.requestLog = ''
    this.error.hidden = true
    this.responseStats.hidden = true
    this.responseNote.hidden = true
    this.responseTools.hidden = true
    this.responseContent.textContent = ''
    this.responseContent.hidden = true
    this.responseHeadersPanel.textContent = ''
    this.responseHeadersPanel.hidden = true
    this.responseRequestPanel.textContent = ''
    this.responseRequestPanel.hidden = true
    this.responseEmpty.hidden = false
    this.emptyTitle.textContent = 'Ready when you are'
    this.emptyDescription.textContent = 'Enter a URL or paste a cURL command, then select Send.'
  }

  /** Reflect draft, history, and running state beside the request name. */
  private updateWorkspaceLabel(): void {
    this.backToDraftButton.hidden = !this.draftBeforeHistory
    this.workspaceStatus.dataset.running = String(Boolean(this.runningId))
    let label = this.draftBeforeHistory ? 'History' : 'Draft'
    if (this.runningId) label = 'Running'
    this.workspaceStatusLabel.textContent = label
  }

  /** Open saved sends in a modal list without replacing the current editor. */
  private showHistory = (): void => {
    this.historyDialog.showModal()
    void this.renderHistory()
  }

  /** Close history and return focus to the header button. */
  private closeHistory = (): void => {
    this.historyDialog.close()
    element('#show-history').focus()
  }

  /** Read the history index and render it. The index holds no request or response bodies. */
  private async renderHistory(): Promise<void> {
    const refresh = ++this.historyRefresh
    try {
      const summaries = await listHistorySummaries(this.storage)
      if (refresh !== this.historyRefresh || this.disposed) return
      this.renderHistoryItems(summaries)
    } catch {
      this.showHistoryError('Could not read request history. Close this window and try again.')
    }
  }

  /** Render sends newest first and expose running requests with an icon and status text. */
  private renderHistoryItems(summaries: HistorySummary[]): void {
    this.historyRefresh += 1
    const items: HTMLLIElement[] = []
    for (const summary of summaries) items.push(this.historyItem(summary))
    this.historyList.replaceChildren(...items)
    this.historyEmpty.hidden = items.length !== 0
    this.historyError.hidden = true
  }

  /** Show a history read, open, or delete failure inside the History dialog. */
  private showHistoryError(message: string): void {
    this.historyError.textContent = message
    this.historyError.hidden = false
  }

  /** Build a safe history row from a static template, including name, URL, date, and result. */
  private historyItem(saved: HistorySummary): HTMLLIElement {
    const template = element<HTMLTemplateElement>('#history-item-template')
    const fragment = template.content.cloneNode(true) as DocumentFragment
    const item = fragment.querySelector<HTMLLIElement>('li')!
    const open = item.querySelector<HTMLButtonElement>('[data-open-history]')!
    open.dataset.openHistory = saved.id
    item.querySelector('[data-history-name]')!.textContent = saved.name
    item.querySelector('[data-history-method]')!.textContent = saved.method
    const url = item.querySelector<HTMLElement>('[data-history-url]')!
    url.textContent = saved.url
    url.title = saved.url
    const sentAt = new Date(saved.sentAt)
    const time = item.querySelector<HTMLTimeElement>('time')!
    time.dateTime = sentAt.toISOString()
    time.textContent = sentAt.toLocaleString()
    const status = item.querySelector<HTMLElement>('[data-history-status]')!
    const isRunning = saved.state === 'running'
    status.dataset.running = String(isRunning)
    const label = status.querySelector<HTMLElement>('[data-history-status-label]')!
    label.textContent = historyStatusLabel(saved)
    label.classList.toggle('response-status', !isRunning)
    label.dataset.success = String(isSuccessStatus(saved.httpStatus))
    const remove = item.querySelector<HTMLButtonElement>('[data-delete-history]')!
    remove.dataset.deleteHistory = saved.id
    remove.setAttribute('aria-label', `Delete ${saved.name}`)
    return item
  }

  /** Open or delete an entry without submitting or altering another history entry. */
  private handleHistoryClick = async (event: MouseEvent): Promise<void> => {
    const target = event.target as Element
    const remove = target.closest<HTMLButtonElement>('[data-delete-history]')
    if (remove) {
      remove.disabled = true
      try {
        const id = remove.dataset.deleteHistory!
        if (this.isPrivate) await deleteSavedRequest(id, this.storage)
        else await controlSavedRequest({type: 'delete-saved-request', id})
      } catch {
        remove.disabled = false
        this.showHistoryError('Could not delete this saved request. Try again.')
      }
      return
    }
    const open = target.closest<HTMLButtonElement>('[data-open-history]')
    if (!open) return
    try {
      const saved = await loadSavedRequest(open.dataset.openHistory!, this.storage)
      if (!saved) return
      if (!this.draftBeforeHistory) this.draftBeforeHistory = this.readPanelSnapshot()
      this.collectionRequest = undefined
      this.collectionDestination = saved.collectionDestination
      this.historySource = saved.collectionRequest
      void this.updateCollectionHeading()
      this.hideImportNotice()
      this.resetResponse()
      this.applyEditorState(saved.editor)
      this.responseId = saved.id
      await this.restoreResponse()
      this.updateWorkspaceLabel()
      this.persistWorkspace()
      this.closeHistory()
    } catch {
      this.showHistoryError('Could not open this saved request. Try again.')
    }
  }

  /** Load all saved editor values and start with a fresh response through the usual send path. */
  private openCollectionRequest = (editor: EditorState, link: CollectionRequestLink): void => {
    this.draftBeforeHistory = undefined
    this.responseId = undefined
    this.responseRevision += 1
    this.hideImportNotice()
    this.resetResponse()
    this.applyEditorState(editor)
    this.collectionRequest = link
    this.collectionDestination = undefined
    this.historySource = undefined
    void this.updateCollectionHeading()
    this.updateWorkspaceLabel()
    this.persistWorkspace()
  }

  /** Save as changes the destination and, unless edited during the save, the request name. */
  private linkCollectionRequest = (link: CollectionRequestLink, name?: string): void => {
    this.collectionRequest = link
    this.collectionDestination = undefined
    this.historySource = undefined
    if (name !== undefined) this.requestName = name
    this.updateRequestName()
    void this.updateCollectionHeading()
    this.persistWorkspace()
  }

  /**
   * Resolve the collection name from storage so restored and renamed collections show their current names.
   * Save as appears only for a request saved in a collection; Save already asks for a destination otherwise.
   * This also refreshes the settings that the request inherits from the collection.
   */
  private async updateCollectionHeading(): Promise<void> {
    void this.updateInheritedSettings()
    const revision = ++this.collectionHeadingRevision
    const heading = element('#request-collection')
    const picker = element<HTMLSelectElement>('#env-picker')
    const saveAs = element('#save-as')
    const link = this.collectionRequest
    const destination = this.collectionDestination
    const collectionId = link?.collectionId ?? destination?.collectionId
    heading.hidden = true
    picker.hidden = true
    saveAs.hidden = true
    if (!collectionId || this.draftBeforeHistory) return
    try {
      const collection = await loadCollection(collectionId)
      if (revision !== this.collectionHeadingRevision || this.disposed) return
      if (!collection) return
      const savedRequest = link ? findCollectionRequest(collection, link.requestId) : undefined
      saveAs.hidden = !savedRequest
      if (link && !savedRequest) return
      const levelId = link?.requestId ?? destination?.folderId ?? collection.id
      const level = findCollectionLevel(collection, levelId)
      if (!level) return
      let folderName = ''
      if ('name' in level && level.id !== collection.id) folderName = level.name
      heading.textContent = folderName ? `${collection.name} / ${folderName}` : collection.name
      heading.title = heading.textContent
      heading.hidden = false
      picker.replaceChildren(...pickerOptions(collectionEnvs(collection)).map(({name, label}) => new Option(label, name ?? '')))
      picker.value = collection.chosenEnv ?? ''
      picker.hidden = false
    } catch {
      // Keep the editor usable when the collection name cannot be read; Save reports storage failures.
    }
  }

  /** Show the protocol settings that the request, history source, or destination inherits from its collection. */
  private async updateInheritedSettings(): Promise<void> {
    const revision = ++this.inheritedSettingsRevision
    const source = this.envSource()
    let levels: ProtocolLevel[] = []
    if (source) {
      try {
        const collection = await loadCollection(source.collectionId)
        if (collection) levels = inheritedProtocolLevels(collection, source.levelId ?? collection.id)
      } catch {
        this.showStorageError('Could not read the settings of this collection. Reopen the panel to try again.')
      }
    }
    if (revision === this.inheritedSettingsRevision && !this.disposed) this.settings.setInherited(levels)
  }

  /** Read the unsaved destination for Save without treating it as an existing API link. */
  private readCollectionDestination = (): CollectionDestination | undefined => this.collectionDestination

  /** Read names for the API, history source, or unsaved destination using the latest collection and selected env. */
  private loadEnvSuggestions = async (): Promise<EnvSuggestion[]> => {
    const source = this.envSource()
    if (!source) return []
    const collection = await loadCollection(source.collectionId, {waitForWrites: true})
    if (!collection) return []
    return requestEnvSuggestions(collection, source.levelId ?? collection.id)
  }

  /** Identify the saved API or unsaved destination whose environment applies to the current editor. */
  private envSource(): {collectionId: string; levelId?: string} | undefined {
    const link = this.collectionRequest ?? this.historySource
    if (link) return {collectionId: link.collectionId, levelId: link.requestId}
    const destination = this.collectionDestination
    if (destination) return {collectionId: destination.collectionId, levelId: destination.folderId}
  }

  /** Persist the selected env before refreshing the collection heading and future suggestions. */
  private chooseEnv = async (): Promise<void> => {
    const collectionId = this.collectionRequest?.collectionId ?? this.collectionDestination?.collectionId
    const picker = element<HTMLSelectElement>('#env-picker')
    if (!collectionId) return
    picker.disabled = true
    try {
      await chooseCollectionEnv(collectionId, picker.value || null)
    } catch (error) {
      this.showError(error instanceof Error ? error.message : 'Could not save the chosen env.')
    } finally {
      picker.disabled = false
      void this.updateCollectionHeading()
    }
  }

  /** Return from a history preview to the untouched draft and its saved response. */
  private backToDraft = async (): Promise<void> => {
    const draft = this.draftBeforeHistory
    if (!draft) return
    this.draftBeforeHistory = undefined
    this.hideImportNotice()
    this.applyEditorState(draft.editor)
    this.collectionRequest = draft.collectionRequest
    this.collectionDestination = draft.collectionDestination
    this.historySource = draft.historySource
    void this.updateCollectionHeading()
    this.responseId = draft.responseId
    try {
      await this.restoreResponse()
    } catch {
      this.showStorageError('Could not restore the draft response. Open history to try again.')
    }
    this.updateWorkspaceLabel()
    this.persistWorkspace()
  }

  /** Open a blank unsaved editor and remember its chosen collection or folder until Save. */
  private startNewRequest = (destination?: CollectionDestination): void => {
    this.clearRequest()
    this.collectionDestination = destination
    void this.updateCollectionHeading()
    this.persistWorkspace()
  }

  /** Empty the editor, destination, and visible response while keeping saved history and background sends. */
  private clearRequest = (): void => {
    this.canPersistWorkspace = true
    this.draftBeforeHistory = undefined
    this.collectionRequest = undefined
    this.collectionDestination = undefined
    this.historySource = undefined
    void this.updateCollectionHeading()
    this.responseId = undefined
    this.hideImportNotice()
    this.resetResponse()
    const empty: RequestDraft = {
      method: 'GET', url: '', params: [], headers: [], body: '', bodyType: 'json', authorization: {type: 'none'}
    }
    this.applyEditorState(editorStateFromDraft(empty))
    this.selectTab(element<HTMLButtonElement>('#params-tab'))
    this.responseTab = 'body'
    this.selectTab(element<HTMLButtonElement>('#response-body-tab'))
    this.responseContent.hidden = true
    this.responseFormat.value = 'pretty'
    this.storageError.hidden = true
    this.updateWorkspaceLabel()
    this.persistWorkspace()
    this.url.focus()
  }

  /**
   * Refresh collection context, suggestions, history, and responses when saved data changes.
   * A private window has its own history, so it ignores the history of normal windows.
   */
  private handleStorageChange = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== 'local' || this.disposed) return
    const envLink = this.envSource()
    if (envLink && changes[COLLECTION_KEY_PREFIX + envLink.collectionId]) {
      this.envAutocomplete.close()
      void this.updateInheritedSettings()
    }
    const collectionId = this.collectionRequest?.collectionId ?? this.collectionDestination?.collectionId
    if (collectionId && changes[COLLECTION_KEY_PREFIX + collectionId]) {
      void this.updateCollectionHeading()
    }
    if (!this.isPrivate) this.handleHistoryChange(changes)
  }

  /** Refresh the history list and the displayed response after a change of saved requests. */
  private handleHistoryChange = (changes: StorageChanges): void => {
    if (this.disposed) return
    const indexChange = changes[HISTORY_INDEX_KEY]
    if (indexChange && this.historyDialog.open) {
      const summaries = (indexChange.newValue ?? []) as HistorySummary[]
      this.renderHistoryItems(summaries)
    }
    for (const [key, change] of Object.entries(changes)) {
      if (!key.startsWith(HISTORY_KEY_PREFIX)) continue
      const id = key.slice(HISTORY_KEY_PREFIX.length)
      if (!change.newValue && this.draftBeforeHistory?.responseId === id) {
        this.draftBeforeHistory.responseId = undefined
        this.persistWorkspace()
      }
      if (id !== this.responseId) continue
      // The request port delivers the full body. The history copy can omit a large body.
      if (change.newValue && this.sentRequestIds.has(id)) continue
      this.responseRevision += 1
      if (change.newValue) this.showSavedResult(change.newValue as SavedRequest)
      else {
        this.responseId = undefined
        this.resetResponse()
        this.updateWorkspaceLabel()
        this.persistWorkspace()
      }
    }
  }

  /** Add an editable row using the static template and focus it on demand. */
  private addRow(group: string, entry?: RequestEntry, focus = false): void {
    const template = element<HTMLTemplateElement>('#entry-template')
    const fragment = template.content.cloneNode(true) as DocumentFragment
    const row = fragment.querySelector<HTMLDivElement>('.entry-row')!
    const enabled = row.querySelector<HTMLInputElement>('[data-field="enabled"]')!
    const key = row.querySelector<HTMLInputElement>('[data-field="key"]')!
    const input = row.querySelector<HTMLInputElement>('[data-field="value"]')!
    const value = group === 'fields' ? this.fieldValue(input) : input
    const labels: Record<string, string> = {params: 'parameter', headers: 'header', fields: 'field'}
    const label = labels[group]
    const description = row.querySelector<HTMLTextAreaElement>('[data-field="description"]')!
    description.setAttribute('aria-label', `${label} description`)
    description.value = entry?.description ?? ''
    if (group === 'fields') this.addUpload(row, entry?.fileNames)
    enabled.setAttribute('aria-label', `Include ${label}`)
    key.setAttribute('aria-label', `${label} key`)
    value.setAttribute('aria-label', `${label} value`)
    const remove = row.querySelector('button')!
    remove.setAttribute('aria-label', `Remove ${label}`)
    enabled.checked = entry?.enabled ?? true
    key.value = entry?.key ?? ''
    value.value = entry?.value ?? ''
    element(`#${group}-rows`).append(fragment)
    if (focus) key.focus()
  }

  /** Allow multiline form values without altering header and query inputs. */
  private fieldValue(input: HTMLInputElement): HTMLTextAreaElement {
    const field = document.createElement('textarea')
    field.rows = 1
    field.dataset.field = 'value'
    field.placeholder = input.placeholder
    field.spellcheck = false
    input.replaceWith(field)
    return field
  }

  /** Add the type and file cells to a form row. Show the chosen file names, or the remembered names after reopening. */
  private addUpload(row: HTMLElement, names?: string[]): void {
    const template = element<HTMLTemplateElement>('#upload-template')
    const cells = template.content.cloneNode(true) as DocumentFragment
    const type = cells.querySelector('select')!
    const files = cells.querySelector<HTMLElement>('.field-files')!
    const picker = files.querySelector('input')!
    const note = files.querySelector('span')!
    const value = row.querySelector<HTMLTextAreaElement>('[data-field="value"]')!
    value.before(type)
    value.after(files)
    type.value = names ? 'file' : 'text'
    picker.dataset.names = JSON.stringify(names ?? [])
    /** Show the active input and mark missing local files. */
    function refresh(): void {
      const file = type.value === 'file'
      value.hidden = file
      files.hidden = !file
      const selected = Array.from(picker.files ?? [], ({name}) => name)
      const remembered = names?.length ? `Select again: ${names.join(', ')}` : ''
      note.textContent = selected.length ? selected.join(', ') : remembered
    }
    type.addEventListener('change', refresh)
    picker.addEventListener('change', refresh)
    refresh()
  }

  /** Snapshot the chosen files in row order before the first asynchronous send step. */
  private uploadFiles(): File[][] {
    const inputs = document.querySelectorAll<HTMLInputElement>('#fields-rows input[type="file"]')
    return Array.from(inputs, (input) => Array.from(input.files ?? []))
  }

  /** Read only names into the editor snapshot, never file bytes or paths. */
  private readField(row: Element, entry: RequestEntry): void {
    const type = row.querySelector('select')
    if (type?.value !== 'file') return
    const picker = row.querySelector<HTMLInputElement>('input[type="file"]')!
    const files = Array.from(picker.files ?? [])
    entry.fileNames = files.length ? files.map((file) => file.name) : JSON.parse(picker.dataset.names!)
    if (this.bodyType.value === 'formdata') entry.value = ''
  }

  /** Read rows in display order, including disabled and duplicate keys. */
  private readRows(group: string): RequestEntry[] {
    const rows = document.querySelectorAll(`#${group}-rows .entry-row`)
    const entries: RequestEntry[] = []
    for (const row of rows) {
      const enabled = row.querySelector<HTMLInputElement>('[data-field="enabled"]')!
      const key = row.querySelector<HTMLInputElement>('[data-field="key"]')!
      const value = row.querySelector<HTMLInputElement | HTMLTextAreaElement>('[data-field="value"]')!
      const entry: RequestEntry = {enabled: enabled.checked, key: key.value, value: value.value}
      const description = row.querySelector<HTMLTextAreaElement>('[data-field="description"]')!.value
      if (description) entry.description = description
      if (group === 'fields') this.readField(row, entry)
      entries.push(entry)
    }
    return entries
  }

  /** Retain disabled rows and match query descriptions to each occurrence of a key. */
  private readUrlParameters = (): void => {
    if (isCurlCommand(this.url.value)) return
    const {search} = editorUrlParts(this.url.value.trim())
    if (search === this.lastUrlSearch) return
    this.lastUrlSearch = search
    const retained: RequestEntry[] = []
    const active: RequestEntry[] = []
    for (const entry of this.readRows('params')) {
      if (!entry.enabled || !entry.key.trim()) retained.push(entry)
      else active.push(entry)
    }
    element('#params-rows').replaceChildren()
    for (const [key, value] of readEditorQuery(search)) {
      const index = active.findIndex((entry) => entry.key === key)
      const previous = index < 0 ? undefined : active.splice(index, 1)[0]
      this.addRow('params', {enabled: true, key, value, description: previous?.description})
    }
    for (const entry of retained) this.addRow('params', entry)
    const rows = element('#params-rows')
    if (!rows.children.length) this.addRow('params')
    this.updateCounts()
  }

  /** Import a pasted cURL command instead of inserting it as URL text. */
  private handleUrlPaste = (event: ClipboardEvent): void => {
    const text = event.clipboardData?.getData('text/plain') ?? ''
    if (!isCurlCommand(text)) return
    event.preventDefault()
    void this.importCurl(text)
  }

  /** Parse a cURL command, fill the editor, and offer Undo for the previous values. */
  private async importCurl(command: string): Promise<void> {
    this.error.hidden = true
    this.showImportNotice('Reading the cURL command…', [], false)
    let imported: CurlImport
    let summary: string
    try {
      const curlImport = await import('../requests/curl-import')
      imported = curlImport.importCurlCommand(command)
      summary = curlImport.describeImport(imported.draft)
    } catch (error) {
      this.hideImportNotice()
      const reason = error instanceof Error ? firstLine(error.message) : ''
      this.showError(`Could not read the cURL command. ${reason}`.trim())
      return
    }

    this.stateBeforeImport = this.readEditorState()
    const importedState = editorStateFromDraft(imported.draft)
    importedState.name = this.stateBeforeImport.name
    this.applyEditorState(importedState)
    this.showImportNotice(summary, imported.warnings, true)
    this.showImportedTab(imported.draft)
    this.persistWorkspace()
    this.url.focus()
  }

  /** Show the import result. Undo is available only after the editor values change. */
  private showImportNotice(summary: string, warnings: string[], canUndo: boolean): void {
    this.importSummary.textContent = summary
    const uniqueWarnings = new Set(warnings.map(firstLine))
    const items: HTMLLIElement[] = []
    for (const warning of uniqueWarnings) {
      const item = document.createElement('li')
      item.textContent = warning
      items.push(item)
    }
    this.importWarnings.replaceChildren(...items)
    this.importWarnings.hidden = items.length === 0
    element('#import-warning-title').hidden = items.length === 0
    this.undoImport.hidden = !canUndo
    this.importNotice.hidden = false
  }

  /** Hide the import result and forget the Undo snapshot. */
  private hideImportNotice = (): void => {
    this.importNotice.hidden = true
    this.stateBeforeImport = undefined
  }

  /** Restore the editor values from before the last cURL import. */
  private undoCurlImport = (): void => {
    const previous = this.stateBeforeImport
    this.hideImportNotice()
    if (!previous) return
    this.applyEditorState(previous)
    this.persistWorkspace()
    this.url.focus()
  }

  /** Open the tab that shows the most important imported values. */
  private showImportedTab(draft: RequestDraft): void {
    let tabId = 'params-tab'
    if (draft.headers.length) tabId = 'headers-tab'
    if (draft.body) tabId = 'body-tab'
    this.selectTab(element<HTMLButtonElement>(`#${tabId}`))
  }

  /** Read every editor value, including auth fields for types that are not selected. */
  private readEditorState(): EditorState {
    const authValues: Record<string, string> = {}
    for (const [id, field] of this.authFields) authValues[id] = field.value
    return {
      ...this.docs.read(),
      ...this.settings.read(),
      ...this.formState(),
      name: this.nameInput.hidden ? this.requestName : this.nameInput.value.trim(),
      method: this.method.value,
      url: this.url.value,
      params: this.readRows('params'),
      headers: this.readRows('headers'),
      body: this.body.value,
      bodyType: this.bodyType.value,
      authType: this.authType.value,
      authValues
    }
  }

  /** Retain inactive form drafts across restarts without saving a placeholder row. */
  private formState(): Partial<EditorState> {
    const fields = this.readRows('fields')
    const first = fields[0]
    const empty = first?.enabled && !first.key && !first.value && !first.fileNames && !first.description
    if (fields.length === 1 && empty) return this.isForm() ? {fields: []} : {}
    return {fields}
  }

  /** Identify body formats that use editable rows. */
  private isForm(): boolean {
    return this.bodyType.value === 'urlencoded' || this.bodyType.value === 'formdata'
  }

  /** Replace every editor value and update the dependent labels, counts, and fields. */
  private applyEditorState(state: EditorState): void {
    this.envAutocomplete.close()
    this.editorRevision += 1
    this.requestName = state.name
    this.nameInput.hidden = true
    this.nameButton.hidden = false
    let hasMethod = false
    for (const option of this.method.options) {
      if (option.value === state.method) hasMethod = true
    }
    if (!hasMethod) this.method.add(new Option(state.method))
    this.method.value = state.method
    this.url.value = state.url
    this.lastUrlSearch = editorUrlParts(state.url).search
    this.replaceRows('params', state.params)
    this.replaceRows('headers', state.headers)
    this.docs.load(state)
    this.settings.load(state)
    this.replaceRows('fields', state.fields ?? [])
    this.body.value = state.body
    this.bodyType.value = state.bodyType
    this.authType.value = state.authType
    for (const [id, field] of this.authFields) field.value = state.authValues[id] ?? ''
    this.updateMethod()
    this.updateAuthorization()
    this.updateCounts()
    this.updateRequestName()
  }

  /** Replace one row group. An empty group keeps one blank row for new input. */
  private replaceRows(group: string, entries: RequestEntry[]): void {
    element(`#${group}-rows`).replaceChildren()
    for (const entry of entries) this.addRow(group, entry)
    if (!entries.length) this.addRow(group)
  }

  /** Show an error above the request tabs. */
  private showError(message: string): void {
    this.error.textContent = message
    this.error.hidden = false
  }

  /** Reflect enabled parameter rows in the URL without losing other URL parts. */
  private updateUrl(): void {
    if (isCurlCommand(this.url.value)) return
    const {address, hash} = editorUrlParts(this.url.value.trim())
    if (!address.trim()) return
    const query = this.readRows('params')
      .filter((entry) => entry.enabled && entry.key.trim())
      .map(editorQueryParameter)
      .join('&')
    this.lastUrlSearch = query ? `?${query}` : ''
    this.url.value = address + this.lastUrlSearch + hash
  }

  /** Count enabled nonempty rows beside each request tab. */
  private updateCounts(): void {
    for (const group of ['params', 'headers']) {
      let count = 0
      for (const entry of this.readRows(group)) {
        if (entry.enabled && entry.key.trim()) count += 1
      }
      const badge = element(`#${group}-count`)
      badge.textContent = String(count)
      badge.hidden = count === 0
    }
  }

  /** Keep query parameters and tab counts in sync with row edits. */
  private handleRowInput = (event: Event): void => {
    const target = event.target as HTMLElement
    if (!target.closest('.entry-row')) return
    if (target.closest('#params-rows')) this.updateUrl()
    this.updateCounts()
  }

  /** Handle request tabs and table controls without submitting the form. */
  private handleEditorClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement
    const tab = target.closest<HTMLButtonElement>('[role="tab"]')
    if (tab) {
      this.selectTab(tab)
      tab.scrollIntoView({block: 'nearest', inline: 'nearest'})
    }
    const add = target.closest<HTMLButtonElement>('[data-add]')
    if (add) {
      this.addRow(add.dataset.add!, undefined, true)
      this.persistWorkspace()
    }
    const remove = target.closest<HTMLButtonElement>('[data-remove]')
    if (!remove) return
    const row = remove.closest('.entry-row')!
    const isParam = Boolean(row.closest('#params-rows'))
    const group = row.parentElement!.id.replace('-rows', '')
    row.remove()
    const rows = element(`#${group}-rows`)
    if (!rows.children.length) this.addRow(group)
    element<HTMLButtonElement>(`[data-add="${group}"]`).focus()
    if (isParam) this.updateUrl()
    this.updateCounts()
    this.persistWorkspace()
  }

  /** Select one accessible tab and show its corresponding panel. */
  private selectTab(selected: HTMLButtonElement): void {
    const list = selected.closest('[role="tablist"]')!
    for (const tab of list.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
      const active = tab === selected
      tab.setAttribute('aria-selected', String(active))
      tab.tabIndex = active ? 0 : -1
      const panel = tab.getAttribute('aria-controls')!
      element(`#${panel}`).hidden = !active
    }
  }

  /** Support arrow, Home, and End keys for every set of tabs. Hidden tabs are skipped. */
  private handleTabKey = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement
    if (target.getAttribute('role') !== 'tab') return
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
    if (!keys.includes(event.key)) return
    event.preventDefault()
    const list = target.closest('[role="tablist"]')!
    const buttons = list.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    const tabs = Array.from(buttons).filter((tab) => !tab.hidden)
    let index = tabs.indexOf(target as HTMLButtonElement)
    if (event.key === 'ArrowLeft') {
      index -= 1
      if (index < 0) index = tabs.length - 1
    }
    if (event.key === 'ArrowRight') index = (index + 1) % tabs.length
    if (event.key === 'Home') index = 0
    if (event.key === 'End') index = tabs.length - 1
    tabs[index].focus()
    tabs[index].click()
  }

  /** Prevent bodies on GET and HEAD while retaining the draft for other methods. */
  private updateMethod = (): void => {
    const method = this.method.value
    const disabled = method === 'GET' || method === 'HEAD'
    this.body.disabled = disabled
    const note = element('#body-note')
    note.hidden = !disabled
    note.textContent = ''
    if (disabled) {
      note.textContent = `${method} requests do not send a body. Select POST, PUT, PATCH, DELETE, or OPTIONS to edit the body.`
    }
    element('#request-method-label').textContent = method
    this.method.dataset.method = method
    this.updateBodyFormat()
  }

  /** Show the editor and hint for the body format. Hide them if the method sends no body, and always keep the user's draft. */
  private updateBodyFormat = (): void => {
    const fields = element<HTMLFieldSetElement>('#form-fields')
    const hasBody = !this.body.disabled
    fields.hidden = !hasBody || !this.isForm()
    fields.disabled = !hasBody
    element('#json-editor').hidden = !hasBody || this.isForm()
    const hint = element('#body-content-type')
    hint.hidden = !hasBody
    this.bodyColors.refresh()
    const multipart = this.bodyType.value === 'formdata'
    fields.classList.toggle('multipart', multipart)
    if (this.isForm()) {
      hint.textContent = multipart
        ? 'BrowserCurl sets the multipart boundary. Select files again after reopening.'
        : 'Default Content-Type: application/x-www-form-urlencoded'
      return
    }
    const isJson = this.bodyType.value === 'json'
    const contentType = isJson ? 'application/json' : 'text/plain'
    const format = isJson ? 'JSON' : 'Text'
    this.body.setAttribute('aria-label', `${format} request body`)
    this.body.placeholder = isJson ? '{\n  "name": "Hello, world"\n}' : 'Enter your request body…'
    hint.textContent = `Default Content-Type: ${contentType}. A Content-Type in the Headers tab overrides this value.`
  }

  /** Open the request name field on click and select its current text. */
  private startRenaming = (): void => {
    this.nameButton.hidden = true
    this.nameInput.hidden = false
    this.nameInput.value = this.requestName
    this.nameInput.placeholder = resolveRequestName('', this.url.value)
    this.nameInput.focus()
    this.nameInput.select()
  }

  /** Save an explicit name, or use the URL hostname when the name is blank. */
  private finishRenaming = (): void => {
    this.requestName = this.nameInput.value.trim()
    this.nameInput.hidden = true
    this.nameButton.hidden = false
    this.updateRequestName()
    this.persistWorkspace()
  }

  /** Display an automatic hostname without turning it into an explicit name when the URL changes. */
  private updateRequestName(): void {
    const name = resolveRequestName(this.requestName, this.url.value)
    this.nameButton.textContent = name
    this.nameButton.title = `Rename ${name}`
    document.title = `${name} · Browser Curl`
  }

  /** Save with Enter or cancel with Escape without sending the request. */
  private handleNameKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') this.nameInput.value = this.requestName
    this.nameInput.blur()
    this.nameButton.focus()
  }

  /** Show fields for the selected authorization while keeping other draft values. */
  private updateAuthorization = (): void => {
    const groups = document.querySelectorAll<HTMLElement>('[data-auth-type]')
    for (const group of groups) group.hidden = group.dataset.authType !== this.authType.value
  }

  /** Read only credentials for the selected authorization type. */
  private readAuthorization(editor: EditorState): RequestAuthorization {
    const values = editor.authValues
    switch (editor.authType) {
      case 'bearer':
        return {type: 'bearer', token: values['bearer-token'] ?? ''}
      case 'basic':
        return {
          type: 'basic',
          username: values['basic-username'] ?? '',
          password: values['basic-password'] ?? ''
        }
      case 'api-key': {
        const location = values['api-key-location']
        return {
          type: 'api-key',
          key: values['api-key-name'] ?? '',
          value: values['api-key-value'] ?? '',
          location: location === 'query' ? 'query' : 'header'
        }
      }
      case 'custom':
        return {type: 'custom', value: values['custom-authorization'] ?? ''}
      default:
        return {type: 'none'}
    }
  }

  /** Leave room for the request editor when expanding the response section. */
  private maximumResponseHeight(): number {
    const main = element('main')
    const heading = element('.request-heading')
    const reserved = heading.offsetHeight + this.responseResizer.offsetHeight + 120
    return Math.max(140, main.clientHeight - reserved)
  }

  /** Clamp the response height to the viewport and update separator accessibility. */
  private setResponseHeight(height: number): void {
    const maximum = this.maximumResponseHeight()
    const bounded = Math.min(height, maximum)
    const nextHeight = Math.max(140, bounded)
    const pixels = Math.round(nextHeight)
    this.responseSection.style.flexBasis = `${pixels}px`
    this.responseResizer.setAttribute('aria-valuenow', String(pixels))
    this.responseResizer.setAttribute('aria-valuemax', String(maximum))
    this.responseResizer.setAttribute('aria-valuetext', `${pixels} pixels`)
  }

  /** Restore the preferred height within the available space without overwriting it. */
  private fitResponse = (): void => {
    const bounds = this.responseSection.getBoundingClientRect()
    const height = this.preferredResponseHeight ?? bounds.height
    this.setResponseHeight(height)
  }

  /** Remember a user-selected height for this panel and future sidebar sessions. */
  private rememberResponseHeight(): void {
    const bounds = this.responseSection.getBoundingClientRect()
    this.preferredResponseHeight = Math.round(bounds.height)
    saveResponseHeight(this.preferredResponseHeight)
  }

  /** Capture a pointer so dragging works outside the divider itself. */
  private startResponseResize = (event: PointerEvent): void => {
    if (event.button !== 0 || this.resizeStart) return
    event.preventDefault()
    const bounds = this.responseSection.getBoundingClientRect()
    this.resizeStart = {pointerId: event.pointerId, y: event.clientY, height: bounds.height}
    this.responseResizer.setPointerCapture(event.pointerId)
    this.responseResizer.focus()
    document.body.classList.add('is-resizing')
  }

  /** Grow the response when its divider moves upward and shrink it downward. */
  private moveResponseResize = (event: PointerEvent): void => {
    if (!this.resizeStart || this.resizeStart.pointerId !== event.pointerId) return
    const distance = this.resizeStart.y - event.clientY
    this.setResponseHeight(this.resizeStart.height + distance)
  }

  /** Release pointer capture and save the selected height after a resize ends. */
  private finishResponseResize = (event: PointerEvent): void => {
    if (!this.resizeStart || this.resizeStart.pointerId !== event.pointerId) return
    this.resizeStart = undefined
    if (this.responseResizer.hasPointerCapture(event.pointerId)) {
      this.responseResizer.releasePointerCapture(event.pointerId)
    }
    document.body.classList.remove('is-resizing')
    this.rememberResponseHeight()
  }

  /** Resize and save with arrow keys, Home, or End. Shift increases the step size. */
  private handleResponseResizeKey = (event: KeyboardEvent): void => {
    const keys = ['ArrowUp', 'ArrowDown', 'Home', 'End']
    if (!keys.includes(event.key)) return
    event.preventDefault()
    const step = event.shiftKey ? 40 : 10
    const bounds = this.responseSection.getBoundingClientRect()
    let height = bounds.height
    if (event.key === 'ArrowUp') height += step
    if (event.key === 'ArrowDown') height -= step
    if (event.key === 'Home') height = 140
    if (event.key === 'End') height = this.maximumResponseHeight()
    this.setResponseHeight(height)
    this.rememberResponseHeight()
  }

  /** Cancel an active request even if the URL field currently fails validation. */
  private handleSendClick = (event: MouseEvent): void => {
    if (!this.runningId) return
    event.preventDefault()
    void this.cancelRunningRequest()
  }

  /** Cancel the displayed running request, including one started before the panel reopened. */
  private async cancelRunningRequest(): Promise<void> {
    if (!this.runningId) return
    try {
      await controlSavedRequest({type: 'cancel-http-request', id: this.runningId})
    } catch {
      this.showStorageError('Could not cancel this request. Try again.')
    }
  }

  /**
   * Send a request, and let the background save it in history.
   * The background saves nothing for a private window, so this panel saves the request and its result in its own memory.
   */
  private async sendAndSave(
    request: HttpRequestPayload,
    editor: SentEditorState,
    id: string,
    multipart?: Uint8Array
  ): Promise<HttpResultMessage> {
    if (!this.isPrivate) return sendThroughBackground(request, editor, id, false, multipart)
    await createSavedRequest(newSavedRequest(id, editor, request), this.storage)
    try {
      const result = await sendThroughBackground(request, editor, id, true, multipart)
      const {historyBodyLimitMb} = await loadSettings().catch(() => DEFAULT_SETTINGS)
      const savedResult = historyResult(result, megabytesToBytes(historyBodyLimitMb))
      await finishSavedRequest(id, savedResult, this.storage)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not send the request.'
      await finishSavedRequest(id, {type: 'error', message}, this.storage)
      throw error
    }
  }

  /**
   * Send current draft values and request a backup of saved collection data without saving editor changes.
   * Nothing is sent during startup, because the panel does not know yet if its window is private.
   */
  private sendRequest = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault()
    if (this.restoringWorkspace || this.preparingSend) return
    if (this.runningId) {
      await this.cancelRunningRequest()
      return
    }
    if (isCurlCommand(this.url.value)) {
      await this.importCurl(this.url.value)
      return
    }
    this.error.hidden = true
    this.hideImportNotice()
    let id: string | undefined
    this.preparingSend = true
    this.send.disabled = true
    this.send.textContent = 'Preparing…'
    try {
      const editor = this.readEditorState()
      const uploads = this.uploadFiles()
      const link = this.collectionRequest ?? this.historySource
      const source = this.envSource()
      let resolved = editor
      let levels: ProtocolLevel[] = []
      let existingLink: CollectionRequestLink | undefined
      let existingDestination: CollectionDestination | undefined
      if (source) {
        // Wait for pending env edits and picker writes before taking the send's collection snapshot.
        const collection = await loadCollection(source.collectionId, {waitForWrites: true})
        const sourceId = source.levelId ?? collection?.id
        let chain
        if (collection && sourceId) {
          chain = link ? requestEnvChain(collection, sourceId) : destinationEnvChain(collection, sourceId)
        }
        if (collection && chain) {
          existingLink = link
          existingDestination = link ? undefined : this.collectionDestination
          levels = inheritedProtocolLevels(collection, sourceId!)
          const result = resolveEditor(chain, collection.chosenEnv ?? null, editor)
          if (result.missing) {
            const names = result.missing.map((name) => `“${name}”`).join(', ')
            const context = collection.chosenEnv ? `env “${collection.chosenEnv}”` : 'no env is chosen'
            throw new Error(`Missing variables: ${names}; ${context}.`)
          }
          resolved = result.editor
        }
      }
      if (this.disposed) return
      const protocolSettings = resolveProtocolSettings(editor.protocolSettings, levels)
      const draft: RequestDraft = {
        ...resolved, uploads,
        authorization: this.readAuthorization(resolved),
        protocol: readProtocolOptions(protocolSettings)
      }
      const request = buildRequest(draft)
      const payload = toPayload(request, draft)
      const body = request.init.body
      const multipart = body instanceof FormData ? await prepareMultipart(body, payload) : undefined
      if (this.disposed) return
      id = crypto.randomUUID()
      this.sentRequestIds.add(id)
      this.resetResponse()
      this.responseId = id
      this.runningId = id
      this.send.disabled = false
      this.setLoading(true)
      this.updateWorkspaceLabel()
      this.persistWorkspace()
      if (existingLink) void requestDiskSync().catch(this.reportDiskSyncFailure)
      this.preparingSend = false
      const sentEditor: SentEditorState = {...editor}
      if (existingLink) sentEditor.collectionRequest = existingLink
      if (existingDestination) sentEditor.collectionDestination = existingDestination
      const result = await this.sendAndSave(payload, sentEditor, id, multipart)
      if (this.disposed || this.responseId !== id) return
      this.showResult(result, payload)
    } catch (error) {
      if (this.disposed || (id && this.responseId !== id)) return
      let message = 'Could not send the request. Check the URL and network connection.'
      if (error instanceof Error) message = error.message
      this.showError(message)
      this.responseEmpty.hidden = false
      this.emptyTitle.textContent = 'No response received'
      this.emptyDescription.textContent = 'Check the request details and try again.'
    } finally {
      if (!id) {
        this.preparingSend = false
        this.send.disabled = false
        this.send.textContent = 'Send'
      }
      if (id && this.responseId === id) {
        this.runningId = undefined
        this.setLoading(false)
        this.updateWorkspaceLabel()
      }
    }
  }

  /** Keep backup messaging failures separate from the HTTP request and its editable draft. */
  private reportDiskSyncFailure = (error: unknown): void => { console.error('Could not start collection disk sync.', error) }

  /** Show response metadata as text, including the complete content type and final URL in tooltips. */
  private renderResponseStats(response: HttpResponsePayload): void {
    const status = `${response.status} ${response.statusText}`.trim()
    element('#response-status').textContent = status
    element('#response-status').dataset.success = String(isSuccessStatus(response.status))
    element('#response-time').textContent = `${response.durationMs} ms`
    const size = formatSize(response.size)
    element('#response-size').textContent = response.isTruncated ? `${size} (cut off)` : size
    element('#response-header-count').textContent = String(response.headers.length)

    let contentType = ''
    for (const [name, value] of response.headers) {
      if (name.toLowerCase() === 'content-type') contentType = value
    }
    const typeElement = element('#response-type')
    typeElement.textContent = responseMediaType(response) || 'Not provided'
    typeElement.title = contentType || 'The server did not send a Content-Type header.'

    const urlElement = element('#response-url')
    urlElement.textContent = response.url
    urlElement.title = response.url
  }

  /** Tell the user about a redirect that was not followed, headers that were not sent, and incomplete cookies or bodies. */
  private showResponseNotes(response: HttpResponsePayload): void {
    const notes: string[] = []
    if (response.redirectTarget !== undefined) {
      notes.push(`Follow redirects is off in the Settings tab. The server redirects to ${response.redirectTarget}.`)
    }
    if (response.isRedirectWithoutTarget) {
      notes.push('The server sent a redirect status without a Location header, so there is no address to follow.')
    }
    if (response.cookieProblem === 'not-reported') {
      notes.push('The browser did not report all response headers in time, so cookies can be missing. Send the request again.')
    }
    if (response.cookieProblem === 'not-saved') {
      notes.push('Could not save the cookies of this response. Send the request again.')
    }
    for (const withheld of response.withheldHeaders ?? []) notes.push(withheldHeadersNote(withheld))
    if (response.skippedHeaders.length) {
      const displayNames = response.skippedHeaders.map(displayHeaderName)
      notes.push(`Not sent, because the browser sets these headers: ${displayNames.join(', ')}.`)
    }
    if (response.isTruncated) {
      const limit = formatSize(response.size)
      notes.push(`The body is larger than the ${limit} maximum response size, so only the first ${limit} is shown. You can change the limit in Settings.`)
    }
    this.responseNote.textContent = notes.join(' ')
    this.responseNote.hidden = notes.length === 0
  }

  /** Reset response state while a request is running and update the send control. */
  private setLoading(loading: boolean): void {
    this.send.textContent = loading ? 'Cancel' : 'Send'
    this.send.classList.toggle('is-loading', loading)
    this.responseSection.setAttribute('aria-busy', String(loading))
    if (!loading) return
    this.copyLabel.textContent = 'Copy'
    this.responseStats.hidden = true
    this.responseNote.hidden = true
    this.responseTools.hidden = true
    this.responseContent.hidden = true
    this.responseHeadersPanel.hidden = true
    this.responseRequestPanel.hidden = true
    this.responseEmpty.hidden = false
    this.emptyTitle.textContent = 'Sending request…'
    this.emptyDescription.textContent = 'Waiting for the server to respond.'
  }

  /** Switch between the response body, the response headers, and the sent request. */
  private handleResponseTab = (event: MouseEvent): void => {
    const target = event.target as HTMLElement
    const tab = target.closest<HTMLButtonElement>('[role="tab"]')
    if (!tab) return
    this.selectTab(tab)
    this.responseTab = tab.dataset.response!
    this.showResponseTab()
  }

  /**
   * Return the response tab to show: the selected tab for a response, or the Request tab for a failed send.
   * A failed send keeps the selected tab, so the next response opens in that tab again.
   */
  private displayedResponseTab(): string {
    return this.response ? this.responseTab : 'request'
  }

  /**
   * Show the displayed response tab and its panel. The panels keep their text, so switching tabs does not render again.
   * The Body and Headers tabs are hidden while a failed send is shown.
   */
  private showResponseTab(): void {
    const hasResponse = Boolean(this.response)
    this.responseBodyTab.hidden = !hasResponse
    this.responseHeadersTab.hidden = !hasResponse
    const tab = this.displayedResponseTab()
    this.selectTab(element<HTMLButtonElement>(`#response-${tab}-tab`))
    this.responseContent.hidden = tab !== 'body'
    this.responseHeadersPanel.hidden = tab !== 'headers'
    this.responseRequestPanel.hidden = tab !== 'request'
    this.responseFormat.hidden = tab !== 'body'
    this.copyLabel.textContent = 'Copy'
  }

  /** Return the body in the selected format. The panel formats JSON only once for each response. */
  private formattedBody(): string {
    if (this.responseFormat.value !== 'pretty') return this.responseBody
    this.prettyBody ??= formatResponse(this.responseBody, true)
    return this.prettyBody
  }

  /** Return the Content-Type that the server sent, or an empty string. */
  private responseContentType(): string {
    const header = this.response?.headers.find(([key]) => key.toLowerCase() === 'content-type')
    return header?.[1] ?? ''
  }

  /** Render server text safely, without interpreting it as HTML. Runs for a new response or a format change. */
  private renderResponseBody = (): void => {
    const placeholder = this.response ? bodyPlaceholder(this.response) : undefined
    const text = placeholder ?? this.formattedBody()
    const isJson = placeholder === undefined && isJsonText(this.responseBody, this.responseContentType())
    this.responseContent.replaceChildren(...(isJson ? jsonNodes(text) : [text]))
    this.copyLabel.textContent = 'Copy'
  }

  /** Return the text of the selected tab: the response headers, the sent request, or the formatted body. */
  private visibleResponseText(): string {
    const tab = this.displayedResponseTab()
    if (tab === 'headers') return this.responseHeaders
    if (tab === 'request') return this.requestLog
    return this.formattedBody()
  }

  /** Copy the visible response text and report clipboard failures in the button. */
  private copyResponse = async (): Promise<void> => {
    const text = this.visibleResponseText()
    try {
      await navigator.clipboard.writeText(text)
      this.copyLabel.textContent = 'Copied'
    } catch {
      this.copyLabel.textContent = 'Copy failed'
    }
  }

  /** Submit the editor with Command+Enter or Control+Enter. */
  private handleShortcut = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey)) return
    event.preventDefault()
    if (document.querySelector('dialog[open]')) return
    if (this.runningId) {
      void this.cancelRunningRequest()
      return
    }
    this.form.requestSubmit()
  }

  /** Preserve the draft, check pending backups, and detach listeners while background work continues. */
  private dispose = (): void => {
    this.persistWorkspace()
    void requestDiskSync().catch(this.reportDiskSyncFailure)
    this.disposed = true
    this.envAutocomplete.dispose()
    this.bodyColors.dispose()
    if (this.resizeStart) this.rememberResponseHeight()
    chrome.storage.onChanged.removeListener(this.handleStorageChange)
    document.body.classList.remove('is-resizing')
    window.removeEventListener('resize', this.fitResponse)
    document.removeEventListener('keydown', this.handleShortcut)
  }
}

new SidebarApp()
