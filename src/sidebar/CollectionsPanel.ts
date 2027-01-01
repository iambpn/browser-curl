/** In-panel collection browsing and Save as forms. Collection writes stay in the side panel. */
import {
  addCollectionFolder, addCollectionRequest, COLLECTION_INDEX_KEY, COLLECTION_KEY_PREFIX, createCollection,
  saveDescription, deleteCollectionItem, exportCollection, findCollectionLevel, findCollectionRequest, listCollections, loadCollection, renameCollectionItem, saveImportedCollection, updateCollectionRequest
} from '../collections/collection-store'
import type {Collection, CollectionItem} from '../collections/collection-store'
import type {CollectionDestination, CollectionRequestLink, EditorState} from '../history/request-state'
import {resolveRequestName} from '../history/request-state'
import {protocolSettingsText} from '../requests/protocol-settings'
import {importPostmanCollection} from '../collections/postman-converter'
import {EnvironmentsEditor} from './EnvironmentsEditor'
import {collectionKindIcon, COLLECTION_ROOT_ICON, FOLDER_ICON} from './collection-icons'
import {containerIds, searchCollections} from '../collections/collection-search'
import {CollectionMenu} from './CollectionMenu'
import type {MenuAction} from './CollectionMenu'
import {icon} from './icons'

/** Find a required control in the sidebar's static markup. */
function element<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector)
  if (!node) throw new Error(`Missing collections element: ${selector}`)
  return node
}

/** Compare complete editor values, treating an absent row group like the editor's default blank row. */
function editorValues(editor: EditorState): string {
  /** Compare the same fields regardless of storage property order. */
  const rows = (entries: EditorState['params']) => (entries.length ? entries : [{enabled: true, key: '', value: ''}])
    .map(({enabled, key, value, description, fileNames}) => [enabled, key, value, description, fileNames])
  const examples = editor.examples?.map(({name, code, status, body, header}) => {
    const headers = Array.isArray(header) ? header.map((row) => [row?.key, row?.value]) : []
    return [name, code, status, body, headers]
  })
  const fields = rows(editor.fields ?? [])
  return JSON.stringify([
    editor.name, editor.method, editor.url, rows(editor.params), rows(editor.headers),
    editor.body, editor.bodyType, editor.authType, editor.description, editor.itemDescription,
    fields, examples, protocolSettingsText(editor.protocolSettings),
    Object.entries(editor.authValues).sort(([a], [b]) => a.localeCompare(b))
  ])
}

/** An untouched editor (on startup or after Clear) has only default controls and blank inputs. */
function isEmptyEditor(editor: EditorState): boolean {
  if (editor.fields?.length || Object.keys(editor.protocolSettings ?? {}).length) return false
  return !editor.description && !editor.examples?.length && !editor.name && !editor.url && !editor.body && editor.method === 'GET' && editor.bodyType === 'json'
    && ['none', 'bearer'].includes(editor.authType)
    && [...editor.params, ...editor.headers].every((row) => row.enabled && !row.key && !row.value && !row.description)
    && Object.entries(editor.authValues).every(([key, value]) => value === (key === 'api-key-location' ? 'header' : ''))
}

/** One indent level in a Save as label. Native selects ignore option padding in some browsers, but keep non-breaking spaces. */
const OPTION_INDENT = '\u00a0'.repeat(4)

/** A selectable collection heading or a folder beneath it, shared by both destination pickers. */
interface DestinationChoice {
  value: string
  path: string
  depth: number
  kind: 'collection' | 'folder'
}

/** List each collection once, followed by its folders in tree order. Saved APIs are not destinations. */
function collectionDestinations(collection: Collection): DestinationChoice[] {
  const choices: DestinationChoice[] = [{
    value: collection.id, path: collection.name, depth: 0, kind: 'collection'
  }]
  /** Preserve folder depth and paths without repeating the collection name in child labels. */
  function appendFolders(items: CollectionItem[], parentPath: string[]): void {
    for (const item of items) {
      if (!('requests' in item)) continue
      const path = [...parentPath, item.name]
      const folderPath = path.join(' / ')
      choices.push({
        value: `${collection.id}/${item.id}`, path: folderPath, depth: path.length, kind: 'folder'
      })
      appendFolders(item.requests, path)
    }
  }
  appendFolders(collection.requests, [])
  return choices
}

/** A collection option serves as its own selectable heading; folders keep their indented paths. */
function destinationOption(choice: DestinationChoice): HTMLOptionElement {
  const icon = choice.kind === 'collection' ? COLLECTION_ROOT_ICON : FOLDER_ICON
  const indent = OPTION_INDENT.repeat(choice.depth)
  const option = new Option(`${indent}${icon} ${choice.path}`, choice.value)
  if (choice.kind === 'collection') option.className = 'destination-root'
  return option
}

/**
 * Stroked 24x24 SVG paths for the row buttons of collections and folders.
 * - `request`: start a new request inside the container.
 * - `folder`: add a folder inside the container.
 */
const ROW_ICON_PATHS = {
  request: ['M12 5v14M5 12h14'],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z', 'M12 10.5v5M9.5 13h5']
} as const

/** Coordinate collection dialogs with the editor through its existing snapshot interface. */
export class CollectionsPanel {
  private environments = new EnvironmentsEditor()
  private dialog = element<HTMLDialogElement>('#collections-dialog')
  private list = element('#collections-list')
  private empty = element('#collections-empty')
  private error = element('#collections-error')
  private saveDialog = element<HTMLDialogElement>('#save-as-dialog')
  private form = element<HTMLFormElement>('#save-as-form')
  private name = element<HTMLInputElement>('#save-request-name')
  private picker = element<HTMLSelectElement>('#save-collection')
  private newName = element<HTMLInputElement>('#new-collection-name')
  private saveError = element('#save-as-error')
  private confirm = element<HTMLButtonElement>('#confirm-save-as')
  private status = element('#collection-save-status')
  private warning = element('#collection-unsaved-warning')
  private deleteWarning = element('#collection-delete-warning')
  private pendingDelete: {collectionId: string; itemId: string; name: string} | undefined
  private exportWarning = element('#collection-export-warning')
  private pendingExport: {collectionId: string} | undefined
  private menu = new CollectionMenu(this.dialog)
  private search = element<HTMLInputElement>('#collection-search')
  /** Containers that the user opened. Every other container is collapsed. */
  private expanded = new Set<string>()
  /** Open containers while a search is active, so a search leaves the normal tree state unchanged. */
  private searchExpanded = new Set<string>()
  private isSearchChanged = false
  private visibleItems: Set<string> | undefined
  private collections: Collection[] = []
  private renaming: {
    collectionId: string; itemId: string; name: string; input: HTMLInputElement; button: HTMLButtonElement
  } | undefined
  private renderingTree = false
  private creatingIn: {collectionId: string; folderId?: string} | undefined
  private createForm = element<HTMLFormElement>('#collection-item-form')
  private createName = element<HTMLInputElement>('#collection-item-name')
  private discardAndContinue: (() => void) | undefined
  private openRevision = 0
  private refresh = 0
  private pickerRefresh = 0
  private pickerReady = false
  private saving = false
  private statusTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private newRequestDialog = element<HTMLDialogElement>('#new-request-dialog')
  private newRequestPicker = element<HTMLSelectElement>('#new-request-collection')
  private newRequestError = element('#new-request-error')
  private newRequestConfirm = element<HTMLButtonElement>('#confirm-new-request')
  private newRequestRefresh = 0
  private newRequestRevision = 0
  private newRequestSubmitting = false

  /** Connect collection actions, saved requests, and the destination picker for new unsaved requests. */
  constructor(
    private readEditor: () => EditorState,
    private openEditor: (editor: EditorState, link: CollectionRequestLink) => void,
    private readLink: () => CollectionRequestLink | undefined,
    private linkEditor: (link: CollectionRequestLink, name?: string) => void,
    private readEditorRevision: () => number,
    private readDestination: () => CollectionDestination | undefined,
    private startNewRequest: (destination?: CollectionDestination) => void
  ) {
    element('#new-request').addEventListener('click', this.showNewRequest)
    element('#cancel-new-request').addEventListener('click', this.cancelNewRequest)
    element('#new-request-form').addEventListener('submit', this.confirmNewRequest)
    this.newRequestPicker.addEventListener('change', this.chooseNewRequestDestination)
    this.newRequestDialog.addEventListener('close', this.invalidateNewRequest)
    element('#show-collections').addEventListener('click', this.show)
    element('#close-collections').addEventListener('click', () => this.dialog.close())
    element('#save-as').addEventListener('click', this.showSaveAs)
    element('#save-request').addEventListener('click', this.saveLinked)
    element('#cancel-save-as').addEventListener('click', () => this.saveDialog.close())
    this.picker.addEventListener('change', this.updateNewCollection)
    this.form.addEventListener('submit', this.save)
    this.list.addEventListener('click', this.openRequest)
    element('#new-collection').addEventListener('click', () => this.showCreate())
    this.search.addEventListener('input', this.updateSearch)
    this.search.addEventListener('keydown', this.handleSearchKey)
    element('#expand-collections').addEventListener('click', this.expandAll)
    element('#collapse-collections').addEventListener('click', this.collapseAll)
    const fileInput = element<HTMLInputElement>('#collection-file')
    element('#import-collection').addEventListener('click', () => fileInput.click())
    fileInput.addEventListener('change', this.importCollection)
    element('#dismiss-collection-import').addEventListener('click', () => {
      element('#collection-import-notice').hidden = true
    })
    element('#cancel-collection-item').addEventListener('click', () => { this.createForm.hidden = true })
    this.createForm.addEventListener('submit', this.createItem)
    element('#cancel-collection-delete').addEventListener('click', this.cancelDelete)
    element('#confirm-collection-delete').addEventListener('click', () => {
      if (this.pendingDelete) void this.deleteItem(this.pendingDelete, true)
    })
    this.dialog.addEventListener('close', this.cancelDelete)
    element('#cancel-collection-export').addEventListener('click', this.cancelExport)
    element('#confirm-collection-export').addEventListener('click', this.downloadCollection)
    this.dialog.addEventListener('close', this.cancelExport)
    element('#cancel-collection-load').addEventListener('click', this.cancelLoad)
    element('#discard-collection-changes').addEventListener('click', () => {
      this.discardAndContinue?.()
    })
    this.dialog.addEventListener('close', this.cancelLoad)
    chrome.storage.onChanged.addListener(this.storageChanged)
    window.addEventListener('pagehide', this.dispose, {once: true})
  }

  /** Read live collections before showing destinations, and skip the dialog when none remain. */
  private showNewRequest = async (): Promise<void> => {
    const button = element<HTMLButtonElement>('#new-request')
    if (button.disabled) return
    button.disabled = true
    this.newRequestRevision += 1
    const revision = this.readEditorRevision()
    try {
      const collections = await this.readAvailableCollections()
      if (this.disposed || revision !== this.readEditorRevision()) return
      if (!collections.length) {
        this.startNewRequest()
        return
      }
      this.renderNewRequestPicker(collections, 'none')
      this.newRequestError.hidden = true
      this.newRequestDialog.showModal()
    } catch {
      if (this.disposed || revision !== this.readEditorRevision()) return
      this.newRequestError.textContent = 'Could not read collections. Close this dialog and try again.'
      this.newRequestError.hidden = false
      this.newRequestPicker.replaceChildren()
      this.newRequestConfirm.disabled = true
      if (!this.newRequestDialog.open) this.newRequestDialog.showModal()
    } finally {
      button.disabled = false
    }
  }

  /** Read only indexed collections and omit entries deleted since their index was read. */
  private async readAvailableCollections(): Promise<Collection[]> {
    const index = await listCollections()
    const collections: Collection[] = []
    for (const {id} of index) {
      const collection = await loadCollection(id)
      if (collection) collections.push(collection)
    }
    return collections
  }

  /** Keep a selected destination while showing collections and nested folders with shared icons. */
  private renderNewRequestPicker(collections: Collection[], selected: string): void {
    const choices = collections.flatMap(collectionDestinations)
    const options = choices.map(destinationOption)
    this.newRequestPicker.replaceChildren(new Option('No collection', 'none'), ...options)
    this.newRequestPicker.value = selected
    const isMissing = !this.newRequestPicker.value
    this.newRequestError.hidden = !isMissing
    if (isMissing) this.newRequestError.textContent = 'The selected collection or folder is no longer available. Choose another destination.'
    this.newRequestConfirm.disabled = isMissing || this.newRequestSubmitting
  }

  /** Require an explicit replacement if another panel removes the selected destination. */
  private chooseNewRequestDestination = (): void => {
    this.newRequestError.hidden = true
    const selected = this.newRequestPicker.value
    this.newRequestConfirm.disabled = this.newRequestSubmitting || selected === ''
  }

  /** Invalidate any pending confirmation when Cancel or Escape closes the dialog. */
  private invalidateNewRequest = (): void => {
    this.newRequestRevision += 1
    this.newRequestRefresh += 1
  }

  /** Cancel or Escape leaves the current draft and saved request untouched. */
  private cancelNewRequest = (): void => {
    this.newRequestDialog.close()
  }

  /** Recheck the chosen container before replacing the editor, without adding a saved request. */
  private confirmNewRequest = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault()
    if (this.newRequestConfirm.disabled || this.newRequestSubmitting) return
    this.newRequestSubmitting = true
    this.newRequestConfirm.disabled = true
    this.newRequestError.hidden = true
    const editorRevision = this.readEditorRevision()
    const dialogRevision = this.newRequestRevision
    const selected = this.newRequestPicker.value
    try {
      let destination: CollectionDestination | undefined
      if (selected !== 'none') {
        const [collectionId, folderId] = selected.split('/')
        const collection = await loadCollection(collectionId, {waitForWrites: true})
        const container = collection && findCollectionLevel(collection, folderId ?? collectionId)
        if (!container || !('requests' in container)) throw new Error('The selected collection or folder is no longer available. Choose another destination.')
        destination = folderId ? {collectionId, folderId} : {collectionId}
      }
      if (this.disposed || !this.newRequestDialog.open || editorRevision !== this.readEditorRevision()) return
      if (dialogRevision !== this.newRequestRevision) return
      this.newRequestDialog.close()
      this.startNewRequest(destination)
    } catch (error) {
      if (!this.newRequestDialog.open || this.disposed || dialogRevision !== this.newRequestRevision) return
      this.newRequestError.textContent = error instanceof Error ? error.message : 'Could not read the selected collection. Try again.'
      this.newRequestError.hidden = false
    } finally {
      this.newRequestSubmitting = false
      this.newRequestConfirm.disabled = !this.newRequestPicker.value
    }
  }

  /** Refresh an open destination dialog after collection changes without replacing the current editor. */
  private async refreshNewRequestPicker(): Promise<void> {
    const revision = ++this.newRequestRefresh
    const selected = this.newRequestPicker.value
    try {
      const collections = await this.readAvailableCollections()
      if (this.disposed || !this.newRequestDialog.open || revision !== this.newRequestRefresh) return
      this.renderNewRequestPicker(collections, selected)
    } catch {
      if (this.disposed || !this.newRequestDialog.open || revision !== this.newRequestRefresh) return
      this.newRequestError.textContent = 'Could not refresh collections. Close this dialog and try again.'
      this.newRequestError.hidden = false
      this.newRequestConfirm.disabled = true
    }
  }

  /** Open a fresh view of all saved collections. Native dialog Escape returns to the editor. */
  private show = (): void => {
    this.cancelLoad()
    this.createForm.hidden = true
    this.clearSearch()
    this.dialog.showModal()
    void this.render()
  }

  /** The open containers of the tree on screen: the search results, or the full tree. */
  private openContainers(): Set<string> {
    return this.search.value.trim() ? this.searchExpanded : this.expanded
  }

  /** Filter the tree while the user types. */
  private updateSearch = (): void => {
    this.isSearchChanged = true
    void this.render()
  }

  /** Escape clears a search first. With an empty search, Escape closes the dialog. */
  private handleSearchKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !this.search.value) return
    event.preventDefault()
    event.stopPropagation()
    this.search.value = ''
    this.updateSearch()
  }

  /** Return to the full tree. The caller renders it. */
  private clearSearch(): void {
    this.search.value = ''
    this.isSearchChanged = false
  }

  /** Open every collection and folder. */
  private expandAll = (): void => {
    const open = this.openContainers()
    for (const id of this.collections.flatMap(containerIds)) open.add(id)
    void this.render()
  }

  /** Open one collection with all of its folders. */
  private async expandCollection(id: string): Promise<void> {
    const collection = await loadCollection(id)
    const ids = collection ? containerIds(collection) : []
    for (const containerId of ids) this.expanded.add(containerId)
  }

  /** Close every collection and folder. */
  private collapseAll = (): void => {
    this.openContainers().clear()
    void this.render()
  }

  /** Find the items that match the search. Open the matches only once, so the user can close them again. */
  private applySearch(collections: Collection[]): void {
    this.collections = collections
    const query = this.search.value.trim()
    if (!query) {
      this.visibleItems = undefined
      return
    }
    const {visible, expanded} = searchCollections(collections, query)
    this.visibleItems = visible
    if (this.isSearchChanged) this.searchExpanded = expanded
    this.isSearchChanged = false
  }

  /** Check if the search shows this item. Without a search, every item is shown. */
  private isVisible = (item: Collection | CollectionItem): boolean => {
    return !this.visibleItems || this.visibleItems.has(item.id)
  }

  /** Build the visible collections, or a message when a search has no matches. */
  private treeRows(): HTMLLIElement[] {
    const rows = this.collections.filter(this.isVisible).map((collection) => this.collectionItem(collection))
    if (rows.length || !this.collections.length) return rows
    const message = document.createElement('li')
    message.id = 'collections-no-match'
    message.className = 'history-empty'
    message.textContent = `No collection, folder, or request matches “${this.search.value.trim()}”.`
    return [message]
  }

  /** Read each indexed collection and ignore results superseded by newer storage events. */
  private async render(): Promise<void> {
    const refresh = ++this.refresh
    try {
      const index = await listCollections()
      const collections = await Promise.all(index.map((summary) => loadCollection(summary.id)))
      if (refresh !== this.refresh || this.disposed) return
      const items = collections.filter((collection): collection is Collection => Boolean(collection))
      const edit = this.renaming
      const focused = edit && document.activeElement === edit.input
      const selection = edit && {start: edit.input.selectionStart, end: edit.input.selectionEnd, direction: edit.input.selectionDirection}
      this.menu.close()
      this.applySearch(items)
      this.renderingTree = true
      try {
        this.list.replaceChildren(...this.treeRows())
      } finally {
        this.renderingTree = false
      }
      // Reuse the live input, including its undo history, and restore focus lost while moving its row.
      if (edit && !edit.input.isConnected) this.renaming = undefined
      else if (focused && edit && selection) {
        edit.input.focus({preventScroll: true})
        edit.input.setSelectionRange(selection.start, selection.end, selection.direction ?? undefined)
      }
      this.empty.hidden = items.length !== 0
      this.error.hidden = true
    } catch {
      if (refresh !== this.refresh || this.disposed) return
      this.error.textContent = 'Could not read collections. Close this panel and try again.'
      this.error.hidden = false
    }
  }

  /** Build a recursive tree using textContent for all saved names. */
  private collectionItem(collection: Collection): HTMLLIElement {
    return this.treeItem(collection, collection, 0)
  }

  /** Build a collection, folder, or API row using the same symbols as variable suggestions and destination pickers. */
  private treeItem(collection: Collection, item: Collection | CollectionItem, depth: number): HTMLLIElement {
    const node = document.createElement('li')
    const row = document.createElement('div')
    row.className = 'collection-row'
    row.style.setProperty('--collection-depth', String(depth))
    const isRequest = 'editor' in item
    const name = isRequest ? item.editor.name : item.name
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'collection-request'
    if (isRequest) {
      button.dataset.openCollectionRequest = item.id
      button.dataset.collectionId = collection.id
      const method = collectionKindIcon('api', item.editor.method)
      method.removeAttribute('aria-hidden')
      method.dataset.collectionMethod = ''
      button.append(method)
    } else {
      const collapsed = !this.openContainers().has(item.id)
      button.setAttribute('aria-expanded', String(!collapsed))
      button.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} ${name}`)
      const marker = document.createElement('span')
      marker.textContent = collapsed ? '▸' : '▾'
      marker.setAttribute('aria-hidden', 'true')
      button.append(marker)
      button.addEventListener('click', () => this.toggle(item.id))
    }
    if (!isRequest) {
      const kind = item.id === collection.id ? 'collection' : 'folder'
      button.append(collectionKindIcon(kind))
    }
    const label = document.createElement('span')
    label.className = 'history-name'
    label.dataset.itemName = ''
    if (isRequest) label.dataset.collectionRequestName = ''
    else if (item.id === collection.id) label.dataset.collectionName = ''
    else label.dataset.folderName = ''
    label.textContent = name
    button.append(label)
    row.append(button)
    const edit = this.renaming
    if (edit?.collectionId === collection.id && edit.itemId === item.id) {
      edit.name = name
      edit.button = button
      button.hidden = true
      row.prepend(edit.input)
    }
    const actions: MenuAction[] = []
    if (!isRequest) {
      const folderId = item.id === collection.id ? undefined : item.id
      row.append(
        this.rowButton('Add request', ROW_ICON_PATHS.request, () => { void this.startRequestIn({collectionId: collection.id, folderId}) }),
        this.rowButton('Add folder', ROW_ICON_PATHS.folder, () => this.showCreate(collection.id, folderId))
      )
      actions.push({label: 'Description', run: () => this.editNotes(collection.id, item.id, name, item.description)})
    }
    actions.push(
      {label: 'Environments', run: () => { void this.environments.open(collection.id, item.id) }},
      {label: 'Rename', run: () => this.renameItem(collection.id, item.id, name, row, button)}
    )
    if (item.id === collection.id) actions.push({label: 'Export', run: () => this.showExport(collection.id, name)})
    const target = {collectionId: collection.id, itemId: item.id, name}
    actions.push({label: 'Delete', run: () => { void this.deleteItem(target) }, isDestructive: true})
    row.append(this.menu.button(name, actions))
    node.append(row)
    if (!isRequest) {
      const children = document.createElement('ul')
      children.className = 'collection-children'
      children.hidden = !this.openContainers().has(item.id)
      children.setAttribute('aria-label', `${name} items`)
      const visibleChildren = item.requests.filter(this.isVisible)
      for (const child of visibleChildren) children.append(this.treeItem(collection, child, depth + 1))
      node.append(children)
    }
    return node
  }

  /** Open or close one collection or folder. */
  private toggle(id: string): void {
    const open = this.openContainers()
    if (open.has(id)) open.delete(id)
    else open.add(id)
    void this.render()
  }

  /** Build an icon button for a row. The name is its accessible label and its tooltip. */
  private rowButton(name: string, paths: readonly string[], run: () => void): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'env-icon-button'
    button.title = name
    button.setAttribute('aria-label', name)
    button.append(icon(paths))
    button.addEventListener('click', run)
    return button
  }

  /** Edit collection and folder notes in a multiline dialog. */
  private editNotes(id: string, levelId: string, name: string, description = ''): void {
    const dialog = document.querySelector<HTMLDialogElement>('#notes-dialog')!
    const input = dialog.querySelector<HTMLTextAreaElement>('textarea')!
    const error = dialog.querySelector<HTMLElement>('#notes-error')!
    dialog.querySelector('h2')!.textContent = `Description · ${name}`
    input.value = description
    error.hidden = true
    dialog.querySelector<HTMLButtonElement>('#cancel-notes')!.onclick = () => dialog.close()
    const panel = this
    /** Persist the description before dismissing the editor. */
    async function submitNotes(event: SubmitEvent): Promise<void> {
      event.preventDefault()
      try {
        await saveDescription(id, levelId, input.value)
        dialog.close()
        await panel.render()
      } catch {
        error.hidden = false
        error.textContent = 'Could not save the description. Try again.'
      }
    }
    dialog.querySelector('form')!.onsubmit = submitNotes
    dialog.showModal()
  }

  /** Commit inline on blur or Enter, and restore the saved name on empty input or Escape. */
  private renameItem(collectionId: string, itemId: string, name: string, row: HTMLElement, button: HTMLButtonElement): void {
    if (row.querySelector('input')) return
    const input = document.createElement('input')
    input.className = 'auth-input collection-rename'
    input.setAttribute('aria-label', 'Name')
    input.value = name
    button.hidden = true
    row.prepend(input)
    const edit = {collectionId, itemId, name, input, button}
    this.renaming = edit
    let cancelled = false
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return
      event.preventDefault()
      cancelled = event.key === 'Escape'
      input.blur()
      edit.button.focus()
    })
    input.addEventListener('blur', async () => {
      // Moving a focused input during refresh is not a user committing the rename.
      if (this.renderingTree || this.renaming !== edit) return
      this.renaming = undefined
      const value = input.value.trim()
      input.remove()
      edit.button.hidden = false
      if (cancelled || value === edit.name) return
      if (!value) return this.showError('Enter a name.')
      try {
        await renameCollectionItem(collectionId, itemId, value)
        await this.render()
      } catch {
        this.showError('Could not rename this item. Try again.')
      }
    })
    input.focus()
    input.select()
  }

  private cancelDelete = (): void => {
    this.pendingDelete = undefined
    this.deleteWarning.hidden = true
  }

  /** Explain which credential values are included before confirming the export of saved request fields. */
  private showExport(collectionId: string, name: string): void {
    // A new prompt must never reactivate an earlier confirmation for the same collection.
    this.pendingExport = {collectionId}
    this.error.hidden = true
    element('#collection-export-message').textContent = `The export for “${name}” excludes environment values. Credentials entered directly in request fields are included. Review those fields before sharing.`
    this.exportWarning.hidden = false
    element('#cancel-collection-export').focus()
  }

  private cancelExport = (): void => {
    this.pendingExport = undefined
    this.exportWarning.hidden = true
  }

  /** A confirmation exports current storage, then downloads through a short-lived object URL. */
  private downloadCollection = async (): Promise<void> => {
    const pending = this.pendingExport
    const confirm = element<HTMLButtonElement>('#confirm-collection-export')
    if (!pending || confirm.disabled) return
    confirm.disabled = true
    this.error.hidden = true
    try {
      const result = await exportCollection(pending.collectionId)
      if (this.pendingExport !== pending || !this.dialog.open || this.disposed) return
      const url = URL.createObjectURL(new Blob([result.json], {type: 'application/json'}))
      const link = document.createElement('a')
      try {
        link.href = url
        link.download = result.fileName
        link.hidden = true
        document.body.append(link)
        link.click()
      } finally {
        link.remove()
        // Let the browser start reading the download before releasing the Blob.
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      this.cancelExport()
    } catch {
      if (this.pendingExport === pending && this.dialog.open && !this.disposed) {
        this.showError('Could not export this collection. Try again.')
      }
    } finally {
      confirm.disabled = false
    }
  }

  /** Recheck current storage before deciding whether a container needs confirmation. */
  private async deleteItem(target: {collectionId: string; itemId: string; name: string}, confirmed = false): Promise<void> {
    const confirm = element<HTMLButtonElement>('#confirm-collection-delete')
    if (confirm.disabled) return
    confirm.disabled = true
    try {
      const deleted = await deleteCollectionItem(target.collectionId, target.itemId, confirmed)
      if (!this.dialog.open || this.disposed) return
      if (!deleted) {
        this.pendingDelete = target
        element('#collection-delete-message').textContent = `Delete “${target.name}” and everything inside it?`
        this.deleteWarning.hidden = false
        element('#cancel-collection-delete').focus()
      } else {
        this.cancelDelete()
        await this.render()
      }
    } catch {
      if (!this.dialog.open || this.disposed) return
      // A collection row may already be gone if only the index write failed.
      this.pendingDelete = target
      element('#collection-delete-message').textContent = `Could not finish deleting “${target.name}”. Try again.`
      this.deleteWarning.hidden = false
    } finally {
      confirm.disabled = false
    }
  }

  private showCreate(collectionId?: string, folderId?: string): void {
    this.creatingIn = collectionId ? {collectionId, folderId} : undefined
    element('#collection-item-label').textContent = collectionId ? 'Folder name' : 'Collection name'
    this.createName.value = ''
    this.createForm.hidden = false
    this.createName.focus()
  }

  /** Create a collection or folder, then show the full tree with the new item in view. */
  private createItem = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault()
    const name = this.createName.value.trim()
    if (!name) return this.showError('Enter a name.')
    const button = element<HTMLButtonElement>('#confirm-collection-item')
    if (button.disabled) return
    button.disabled = true
    try {
      const parent = this.creatingIn
      if (parent) {
        await addCollectionFolder(parent.collectionId, name, parent.folderId)
        for (const id of this.openContainers()) this.expanded.add(id)
        this.expanded.add(parent.folderId ?? parent.collectionId)
      } else await createCollection(name)
      this.clearSearch()
      this.createForm.hidden = true
      await this.render()
    } catch {
      this.showError('Could not create this item. Try again.')
    } finally {
      button.disabled = false
    }
  }

  private showError(message: string): void {
    this.error.textContent = message
    this.error.hidden = false
  }

  /** Convert the entire file before writing anything, then open the newly created tree. */
  private importCollection = async (): Promise<void> => {
    const input = element<HTMLInputElement>('#collection-file')
    const file = input.files?.[0]
    const button = element<HTMLButtonElement>('#import-collection')
    if (!file || button.disabled) return
    button.disabled = true
    this.error.hidden = true
    element('#collection-import-notice').hidden = true
    try {
      if (!/\.json$/i.test(file.name)) throw new Error('Choose one .json Postman Collection file.')
      const imported = importPostmanCollection(await file.text())
      let id: string
      try { id = await saveImportedCollection(imported.collection) } catch {
        throw new Error('Could not save the imported collection. Try importing the file again.')
      }
      if (this.disposed) return
      await this.expandCollection(id)
      this.clearSearch()
      this.createForm.hidden = true
      await this.render()
      element('#collection-import-summary').textContent = `Imported “${imported.collection.name}”.`
      const warnings = imported.warnings.map((message) => {
        const row = document.createElement('li')
        row.textContent = message
        return row
      })
      element('#collection-import-warnings').replaceChildren(...warnings)
      element('#collection-import-warning-title').hidden = warnings.length === 0
      element('#collection-import-warnings').hidden = warnings.length === 0
      element('#collection-import-notice').hidden = false
    } catch (error) {
      if (!this.disposed) this.showError(error instanceof Error ? error.message : 'Could not read this file. Try importing it again.')
    } finally {
      input.value = ''
      button.disabled = false
    }
  }

  /** Reload the selected request at click time instead of opening a stale cached snapshot. */
  private openRequest = async (event: MouseEvent): Promise<void> => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-open-collection-request]')
    if (!button) return
    await this.loadRequest({collectionId: button.dataset.collectionId!, requestId: button.dataset.openCollectionRequest!})
  }

  /** Protect current edits with an in-panel choice, then re-read the destination when Discard is selected. */
  private async loadRequest(link: CollectionRequestLink, discard = false): Promise<void> {
    const revision = ++this.openRevision
    try {
      const collection = await loadCollection(link.collectionId)
      const request = collection && findCollectionRequest(collection, link.requestId)
      if (!request) throw new Error('Request is no longer available.')
      const dirty = !discard && await this.hasUnsavedChanges()
      if (revision !== this.openRevision || !this.dialog.open || this.disposed) return
      if (dirty) {
        this.confirmDiscard('Discard them and load the selected request?', () => { void this.loadRequest(link, true) })
        return
      }
      this.openEditor(request.editor, link)
      this.dialog.close()
    } catch {
      if (revision !== this.openRevision || !this.dialog.open || this.disposed) return
      this.error.textContent = 'Could not open this saved request. Close this panel and try again.'
      this.error.hidden = false
    }
  }

  /** Ask before an action replaces unsaved editor changes. The Discard button runs the action. */
  private confirmDiscard(question: string, discardAndContinue: () => void): void {
    this.discardAndContinue = discardAndContinue
    element('#collection-unsaved-message').textContent = `You have unsaved changes. ${question}`
    this.warning.hidden = false
    element('#cancel-collection-load').focus()
  }

  /** Start an unsaved request inside a collection or folder. Unsaved editor changes need a confirmation first. */
  private async startRequestIn(destination: CollectionDestination, discard = false): Promise<void> {
    const revision = ++this.openRevision
    const {collectionId, folderId} = destination
    try {
      const collection = await loadCollection(collectionId)
      const container = collection && findCollectionLevel(collection, folderId ?? collectionId)
      if (!container || !('requests' in container)) throw new Error('The collection or folder is no longer available.')
      const dirty = !discard && await this.hasUnsavedChanges()
      if (revision !== this.openRevision || !this.dialog.open || this.disposed) return
      if (dirty) {
        this.confirmDiscard('Discard them and start a new request?', () => { void this.startRequestIn(destination, true) })
        return
      }
      this.dialog.close()
      this.startNewRequest(folderId ? {collectionId, folderId} : {collectionId})
    } catch {
      if (revision !== this.openRevision || !this.dialog.open || this.disposed) return
      this.showError('Could not start a request here. Close this panel and try again.')
    }
  }

  /** Compare against storage at load time, including changes made by another open panel. */
  private async hasUnsavedChanges(): Promise<boolean> {
    const link = this.readLink()
    if (!link) return !isEmptyEditor(this.readEditor())
    const collection = await loadCollection(link.collectionId)
    const request = collection && findCollectionRequest(collection, link.requestId)
    return !request || editorValues(request.editor) !== editorValues(this.readEditor())
  }

  /** Cancel and closing the panel never replace the editor or retain a pending discard action. */
  private cancelLoad = (): void => {
    this.openRevision += 1
    this.discardAndContinue = undefined
    this.warning.hidden = true
  }

  /** Suggest the current name and preselect an unsaved request's chosen collection or folder when present. */
  private showSaveAs = (): void => {
    const editor = this.readEditor()
    this.name.value = resolveRequestName(editor.name, editor.url)
    this.newName.value = ''
    this.saveError.hidden = true
    this.status.hidden = true
    this.picker.replaceChildren()
    const destination = this.readDestination()
    if (destination) {
      const selected = destination.folderId ? `${destination.collectionId}/${destination.folderId}` : destination.collectionId
      this.picker.append(new Option('', selected))
    }
    this.saveDialog.showModal()
    void this.refreshPicker()
  }

  /** Refresh destinations without losing an in-progress form or the user's selected collection. */
  private async refreshPicker(): Promise<void> {
    const refresh = ++this.pickerRefresh
    const selected = this.picker.value
    this.pickerReady = false
    this.confirm.disabled = true
    try {
      const index = await listCollections()
      const collections = await Promise.all(index.map(({id}) => loadCollection(id)))
      if (refresh !== this.pickerRefresh || this.disposed) return
      this.renderPicker(collections.filter((item): item is Collection => Boolean(item)), selected)
      this.pickerReady = true
      this.confirm.disabled = this.saving
    } catch {
      if (refresh !== this.pickerRefresh || this.disposed) return
      this.saveError.textContent = 'Could not read collections. Close this form and try again.'
      this.saveError.hidden = false
    }
  }

  /**
   * List each collection once as a selectable heading, followed by its folders as paths.
   * Keep New collection selected on first use when the index is empty.
   */
  private renderPicker(collections: Collection[], selected: string): void {
    const choices = collections.flatMap(collectionDestinations)
    const options = choices.map(destinationOption)
    const newCollection = new Option('\uff0b New collection', 'new')
    this.picker.replaceChildren(...options, newCollection)
    const values = Array.from(this.picker.options, (option) => option.value)
    if (values.includes(selected)) this.picker.value = selected
    this.updateNewCollection()
  }

  /** Require a new collection name only when the user chooses to create one. */
  private updateNewCollection = (): void => {
    const isNew = this.picker.value === 'new'
    element('#new-collection-field').hidden = !isNew
    this.newName.required = isNew
  }

  /** Report success only after storage accepts both the collection and its index. */
  private save = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault()
    if (this.saving || !this.pickerReady) return
    const name = this.name.value.trim()
    const collectionName = this.newName.value.trim()
    const isNew = this.picker.value === 'new'
    if (!name || (isNew && !collectionName)) {
      this.saveError.textContent = !name ? 'Enter a request name.' : 'Enter a collection name.'
      this.saveError.hidden = false
      return
    }
    this.saving = true
    this.confirm.disabled = true
    this.saveError.hidden = true
    try {
      const editorRevision = this.readEditorRevision()
      const editor = this.readEditor()
      const [id, folderId] = this.picker.value.split('/')
      const destination = isNew ? {name: collectionName} : {id, folderId}
      const link = await addCollectionRequest(destination, {...editor, name})
      // The snapshot is saved, but Clear or loading another request must keep its own editor and link.
      if (this.disposed || editorRevision !== this.readEditorRevision()) return
      // Link the saved copy, but apply its name only if the user has not edited the name while saving.
      this.linkEditor(link, this.readEditor().name === editor.name ? name : undefined)
      this.saveDialog.close()
      this.showSavedStatus()
    } catch {
      this.saveError.textContent = 'Could not save this request to the collection. Your request was not saved. Try again.'
      this.saveError.hidden = false
    } finally {
      this.saving = false
      this.confirm.disabled = !this.pickerReady
    }
  }

  /** Save back to the linked request, or let the user choose a destination when the link is absent or deleted. */
  private saveLinked = async (): Promise<void> => {
    if (this.saving) return
    const link = this.readLink()
    if (!link) return this.showSaveAs()
    this.saving = true
    clearTimeout(this.statusTimer)
    this.status.hidden = true
    try {
      const saved = await updateCollectionRequest(link, this.readEditor())
      if (saved) this.showSavedStatus()
      else this.showSaveAs()
    } catch {
      this.status.textContent = 'Could not save this request to the collection. Your request was not saved. Try again.'
      this.status.hidden = false
    } finally {
      this.saving = false
      this.confirm.disabled = !this.pickerReady
    }
  }

  /** Confirm successful storage writes briefly beside the Save actions. */
  private showSavedStatus(): void {
    this.status.textContent = 'Request saved to collection.'
    this.status.hidden = false
    clearTimeout(this.statusTimer)
    this.statusTimer = setTimeout(() => { this.status.hidden = true }, 4000)
  }

  /** Refresh open collection views for changes from this panel or another side panel. */
  private storageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area !== 'local' || this.disposed) return
    const changed = Object.keys(changes).some((key) => key === COLLECTION_INDEX_KEY || key.startsWith(COLLECTION_KEY_PREFIX))
    if (!changed) return
    if (this.dialog.open) void this.render()
    if (this.saveDialog.open) void this.refreshPicker()
    if (this.newRequestDialog.open) void this.refreshNewRequestPicker()
  }

  /** Detach the collection listener when the side panel closes. */
  private dispose = (): void => {
    this.disposed = true
    clearTimeout(this.statusTimer)
    chrome.storage.onChanged.removeListener(this.storageChanged)
  }
}
