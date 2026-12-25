/** Show and edit the protocol settings of the current request in the Settings tab. */
import type {EditorState} from '../history/request-state'
import {
  BOOLEAN_SETTING_DEFAULTS, DISABLED_HEADERS_SETTING, isRemovableHeader, isSettingsObject, readProtocolOptions,
  resolveProtocolSettings, unappliedSettings
} from '../requests/protocol-settings'
import type {ProtocolLevel, ProtocolSettings, UnappliedSetting} from '../requests/protocol-settings'

/** The headers that browsers add and that BrowserCurl can leave out, in display order. */
const AUTOMATIC_HEADERS = [
  'Accept', 'Accept-Encoding', 'Accept-Language', 'Content-Type', 'User-Agent', 'Sec-Fetch-Site', 'Sec-Fetch-Mode',
  'Sec-Fetch-Dest', 'Sec-Fetch-Storage-Access', 'Sec-CH-UA', 'Sec-CH-UA-Mobile', 'Sec-CH-UA-Platform'
]

/** Find a required element of the Settings tab. */
function element<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector)
  if (!node) throw new Error(`Missing settings element: ${selector}`)
  return node
}

/** Hold the request's own settings, and show them together with the settings of its folders and collection. */
export class ProtocolSettingsPanel {
  private selects = document.querySelectorAll<HTMLSelectElement>('[data-protocol-setting]')
  private maximum = element<HTMLInputElement>('#max-redirects')
  private headerList = element('#automatic-headers')
  private inheritHeaders = element<HTMLButtonElement>('#inherit-automatic-headers')
  private unappliedSection = element('#unapplied-settings')
  private unappliedList = element<HTMLUListElement>('#unapplied-settings-list')
  private count = element('#settings-count')
  private own: ProtocolSettings = {}
  private levels: ProtocolLevel[] = []

  /**
   * Connect the controls. encodingChanged runs after the user turns URL encoding on or off.
   * changed runs after a button edit, because a button sends no input event that saves the draft.
   */
  constructor(private encodingChanged: () => void, private changed: () => void) {
    for (const select of this.selects) select.addEventListener('change', () => this.editChoice(select))
    this.maximum.addEventListener('input', this.editMaximum)
    this.headerList.addEventListener('change', this.editHeaders)
    this.inheritHeaders.addEventListener('click', this.useInheritedHeaders)
    this.render()
  }

  /** Replace the request's own settings. Inherited settings stay until setInherited replaces them. */
  load(editor: EditorState): void {
    this.own = {...editor.protocolSettings}
    this.render()
  }

  /** Replace the settings that the request inherits, from the inner folder to the collection. */
  setInherited(levels: ProtocolLevel[]): void {
    this.levels = levels
    this.render()
  }

  /** Return the request's own settings for the editor snapshot. A request without settings adds nothing. */
  read(): Partial<EditorState> {
    return Object.keys(this.own).length ? {protocolSettings: {...this.own}} : {}
  }

  /** Return true when the request sends its query text as entered. */
  isUrlEncodingOff(): boolean {
    const settings = resolveProtocolSettings(this.own, this.levels)
    return readProtocolOptions(settings)?.disableUrlEncoding ?? false
  }

  /** Return true when a request without own settings sends its query text as entered. */
  isInheritedUrlEncodingOff(): boolean {
    const settings = resolveProtocolSettings(undefined, this.levels)
    return readProtocolOptions(settings)?.disableUrlEncoding ?? false
  }

  /** Return the level that supplies a setting when the request itself has no value. */
  private inheritedLevel(name: string): ProtocolLevel | undefined {
    return this.levels.find((level) => Object.hasOwn(level.settings, name))
  }

  /** Set one of the request's own settings, or remove it when the value is undefined. */
  private setOwn(name: string, value: unknown): void {
    const {[name]: _replaced, ...others} = this.own
    this.own = value === undefined ? others : {...others, [name]: value}
  }

  /** Save an On, Off, or default choice. */
  private editChoice(select: HTMLSelectElement): void {
    const wasEncodingOff = this.isUrlEncodingOff()
    const value = select.value ? select.value === 'true' : undefined
    this.setOwn(select.dataset.protocolSetting!, value)
    this.render()
    if (this.isUrlEncodingOff() !== wasEncodingOff) this.encodingChanged()
  }

  /** Save a whole number, use the default for an empty field, and undo any other input. */
  private editMaximum = (): void => {
    const text = this.maximum.value.trim()
    if (/^\d*$/.test(text)) this.setOwn('maxRedirects', text ? Number(text) : undefined)
    this.render()
  }

  /**
   * Save the turned-off headers. The request's own list replaces the inherited one, so the first edit copies that list.
   * Entries that have no checkbox stay in the list for export.
   */
  private editHeaders = (event: Event): void => {
    const checkbox = event.target as HTMLInputElement
    const name = checkbox.value
    const headers: ProtocolSettings = {...this.headerSettings()}
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === name) delete headers[key]
    }
    if (checkbox.checked) headers[name] = true
    const isDefault = !Object.keys(headers).length && !this.inheritedLevel(DISABLED_HEADERS_SETTING)
    this.setOwn(DISABLED_HEADERS_SETTING, isDefault ? undefined : headers)
    this.render()
    this.headerList.querySelector<HTMLInputElement>(`[value="${CSS.escape(name)}"]`)?.focus()
  }

  /** Remove the request's own header list, so the inherited list applies again. */
  private useInheritedHeaders = (): void => {
    this.setOwn(DISABLED_HEADERS_SETTING, undefined)
    this.render()
    this.changed()
  }

  /** Return the header list that applies to the request, or an empty list when the value is not a JSON object. */
  private headerSettings(): ProtocolSettings {
    const headers = resolveProtocolSettings(this.own, this.levels)[DISABLED_HEADERS_SETTING]
    return isSettingsObject(headers) ? headers : {}
  }

  /** Update every control, the not-applied list, and the tab badge from the current settings. */
  private render(): void {
    const settings = resolveProtocolSettings(this.own, this.levels)
    for (const select of this.selects) this.renderChoice(select)
    this.renderMaximum()
    this.renderHeaders()
    const unapplied = unappliedSettings(settings)
    this.renderUnapplied(unapplied)
    const unappliedNames = new Set(unapplied.map(({name}) => name))
    const appliedNames = Object.keys(settings).filter((name) => !unappliedNames.has(name))
    this.count.textContent = String(appliedNames.length)
    this.count.hidden = appliedNames.length === 0
    this.revealCount()
  }

  /** Scroll the tab strip to its end, where this tab is, so that a narrow panel does not cut off the count. */
  private revealCount(): void {
    const tab = element('#protocol-tab')
    if (tab.ariaSelected === 'true') tab.parentElement!.scrollLeft = tab.parentElement!.scrollWidth
  }

  /** Name the folder or collection that supplies a setting, or hide the note when the request has its own value. */
  private renderSource(name: string): void {
    const source = element(`[data-setting-source="${name}"]`)
    const level = Object.hasOwn(this.own, name) ? undefined : this.inheritedLevel(name)
    source.hidden = !level
    source.textContent = level ? `Set by “${level.name}”.` : ''
  }

  /** Show the request's own choice, or the inherited or default value in the first option. */
  private renderChoice(select: HTMLSelectElement): void {
    const name = select.dataset.protocolSetting!
    const ownValue = this.own[name]
    select.value = typeof ownValue === 'boolean' ? String(ownValue) : ''
    const inheritedValue = this.inheritedLevel(name)?.settings[name]
    const isInherited = typeof inheritedValue === 'boolean'
    const value = isInherited ? inheritedValue : BOOLEAN_SETTING_DEFAULTS.get(name)
    const label = select.querySelector(`option[value="${value}"]`)!.textContent
    select.options[0].textContent = `${isInherited ? 'Inherited' : 'Default'}: ${label}`
    this.renderSource(name)
  }

  /** Show the request's own maximum, and the inherited or default maximum as the placeholder. */
  private renderMaximum(): void {
    const ownOptions = readProtocolOptions(this.own)
    const inheritedOptions = readProtocolOptions(resolveProtocolSettings(undefined, this.levels))
    this.maximum.value = String(ownOptions?.maxRedirects ?? '')
    const inherited = inheritedOptions?.maxRedirects
    this.maximum.placeholder = inherited === undefined ? 'Default: 20' : `Inherited: ${inherited}`
    this.renderSource('maxRedirects')
  }

  /** Show one checkbox for each automatic header, and for other removable headers in the list. */
  private renderHeaders(): void {
    const headers = this.headerSettings()
    const names = new Map(AUTOMATIC_HEADERS.map((name) => [name.toLowerCase(), name]))
    const checkedNames = new Set<string>()
    for (const [name, isDisabled] of Object.entries(headers)) {
      const key = name.toLowerCase()
      if (!isDisabled || !isRemovableHeader(name)) continue
      checkedNames.add(key)
      if (!names.has(key)) names.set(key, name)
    }
    const labels: HTMLLabelElement[] = []
    for (const [key, name] of names) {
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.value = key
      checkbox.checked = checkedNames.has(key)
      const label = document.createElement('label')
      label.append(checkbox, name)
      labels.push(label)
    }
    this.headerList.replaceChildren(...labels)
    const hasOwnList = Object.hasOwn(this.own, DISABLED_HEADERS_SETTING)
    this.inheritHeaders.hidden = !hasOwnList || !this.inheritedLevel(DISABLED_HEADERS_SETTING)
    this.renderSource(DISABLED_HEADERS_SETTING)
  }

  /** List the settings that are kept for export only, with their values and reasons. */
  private renderUnapplied(settings: UnappliedSetting[]): void {
    const template = element<HTMLTemplateElement>('#unapplied-setting-template')
    const items: DocumentFragment[] = []
    for (const {name, value, reason} of settings) {
      const item = template.content.cloneNode(true) as DocumentFragment
      item.querySelector('code')!.textContent = `${name}: ${JSON.stringify(value)}`
      const [settingName] = name.split('.')
      const level = Object.hasOwn(this.own, settingName) ? undefined : this.inheritedLevel(settingName)
      const source = level ? ` Set by “${level.name}”.` : ''
      item.querySelector('p')!.textContent = reason + source
      items.push(item)
    }
    this.unappliedList.replaceChildren(...items)
    this.unappliedSection.hidden = items.length === 0
  }
}
