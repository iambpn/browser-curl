/** Manage request descriptions and example responses in the current draft. */
import {formatResponse} from '../responses/format-response'
import {isJsonText, jsonNodes} from '../shared/json-highlight'
import {icon, TRASH_ICON} from './icons'
import type {EditorState, SavedExample} from '../history/request-state'
import type {HttpResponsePayload} from '../requests/http-messages'

/** Show the headers and the formatted body, with colors for JSON. The original response body stays unchanged for export. */
function exampleContent(example: SavedExample): (Node | string)[] {
  const headers = Array.isArray(example.header) ? example.header : []
  const lines = headers.map((header) => `${header?.key}: ${header?.value}`)
  const body = String(example.body ?? '')
  const display = formatResponse(body, true)
  const heading = lines.length ? `${lines.join('\n')}\n\n` : ''
  return [heading, ...(isJsonText(body) ? jsonNodes(display) : [display])]
}

/** Keep examples separate from the live response and save edits with the request. */
export class RequestDocs {
  private description = document.querySelector<HTMLTextAreaElement>('#description')!
  private item = document.querySelector<HTMLTextAreaElement>('#item-description')!
  private name = document.querySelector<HTMLInputElement>('#example-name')!
  private save = document.querySelector<HTMLButtonElement>('#save-example')!
  private list = document.querySelector<HTMLElement>('#examples')!
  private examples: SavedExample[] = []
  private response?: HttpResponsePayload

  /** Notify the workspace when examples change outside normal input events. */
  constructor(private changed: () => void) {
    this.save.addEventListener('click', this.add)
    this.name.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      if (!this.save.disabled) this.add()
    })
    this.render()
  }

  /** Restore metadata without retaining edits from another request. */
  load(editor: EditorState): void {
    this.description.value = editor.description ?? ''
    this.item.value = editor.itemDescription ?? ''
    document.querySelector<HTMLElement>('#item-notes')!.hidden = !editor.itemDescription
    this.name.value = ''
    this.examples = editor.examples?.slice() ?? []
    this.render()
  }

  /** Return independent lists so later edits leave existing snapshots intact. */
  read(): Partial<EditorState> {
    const data: Partial<EditorState> = {}
    if (this.description.value) data.description = this.description.value
    if (this.item.value) data.itemDescription = this.item.value
    if (this.examples.length) data.examples = this.examples.slice()
    return data
  }

  /** Only offer complete text responses for capture. */
  setResponse(response?: HttpResponsePayload): void {
    this.response = response
    const isRedirect = response?.redirectTarget !== undefined || response?.isRedirectWithoutTarget
    const isBodyMissing = response?.isBodyOmitted || isRedirect
    this.save.disabled = !response || response.isBinary || response.isTruncated || Boolean(isBodyMissing)
  }

  /** Add the displayed response under the name supplied by the user. Collections never hold received cookies. */
  private add = (): void => {
    const response = this.response
    if (!response || this.save.disabled) return
    const name = this.name.value.trim()
    if (!name) {
      this.name.focus()
      this.name.placeholder = 'Enter a name first'
      return
    }
    const headers = response.headers.filter(([key]) => key !== 'set-cookie')
    const header = headers.map(([key, value]) => ({key, value}))
    this.examples.push({name, header, code: response.status, status: response.statusText, body: response.body})
    this.name.value = ''
    this.render()
    this.changed()
  }

  /** Show imported content as plain text, including status, headers and formatted body. */
  private render(): void {
    this.list.replaceChildren()
    if (!this.examples.length) this.list.textContent = 'No saved examples.'
    for (const [index, example] of this.examples.entries()) {
      const details = document.createElement('details')
      const summary = document.createElement('summary')
      const status = [example.code, example.status].filter(Boolean).join(' ')
      summary.textContent = status ? `${example.name} · ${status}` : example.name
      const preview = document.createElement('pre')
      preview.append(...exampleContent(example))
      details.append(summary, preview)
      const row = document.createElement('div')
      row.className = 'example'
      row.append(details, this.deleteButton(index))
      this.list.append(row)
    }
  }

  /** Build the icon button that deletes one example. It stays outside the summary, so a click does not open the example. */
  private deleteButton(index: number): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'history-delete'
    button.title = 'Delete example'
    button.setAttribute('aria-label', `Delete example ${this.examples[index].name}`)
    button.append(icon(TRASH_ICON))
    button.addEventListener('click', () => {
      this.examples.splice(index, 1)
      this.render()
      this.changed()
    })
    return button
  }
}
