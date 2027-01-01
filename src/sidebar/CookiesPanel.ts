/** Show the saved cookies of this window type, delete one cookie, or delete all of them. */
import {clearCookies, deleteCookie, listCookies} from '../cookies/cookie-client'
import {COOKIE_KEYS} from '../cookies/cookie-types'
import type {SavedCookie} from '../cookies/cookie-types'

/** Find a required element of the Cookies window. */
function element<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector)
  if (!node) throw new Error(`Missing cookie element: ${selector}`)
  return node
}

/** Describe where the browser sends a cookie and how long it stays. */
function cookieDetails(cookie: SavedCookie): string {
  const host = cookie.isHostOnly ? cookie.domain : `${cookie.domain} and its subdomains`
  const end = cookie.expiresAt === undefined
    ? 'Until the browser closes'
    : `Until ${new Date(cookie.expiresAt).toLocaleString()}`
  const details = [host, cookie.path, end]
  if (cookie.isSecure) details.push('Secure')
  if (cookie.isHttpOnly) details.push('HttpOnly')
  return details.join(' · ')
}

/** Manage the Cookies window. */
export class CookiesPanel {
  private dialog = element<HTMLDialogElement>('#cookies-dialog')
  private list = element<HTMLUListElement>('#cookies-list')
  private empty = element('#cookies-empty')
  private error = element('#cookies-error')
  private clearButton = element<HTMLButtonElement>('#clear-cookies')
  private refreshRevision = 0

  /** Connect the window. isPrivate returns true when the panel belongs to a private window. */
  constructor(private isPrivate: () => boolean) {
    element('#show-cookies').addEventListener('click', this.open)
    element('#close-cookies').addEventListener('click', this.close)
    this.clearButton.addEventListener('click', this.clear)
    chrome.storage.onChanged.addListener(this.handleStorageChange)
  }

  /** Open the window and read the cookies. */
  private open = (): void => {
    element('#cookies-description').textContent = this.isPrivate()
      ? 'Cookies that responses set in private windows. They are deleted when the last private window closes.'
      : 'Cookies that responses set. They are separate from the cookies of your browser.'
    this.dialog.showModal()
    void this.refresh()
  }

  /** Close the window and return focus to the header button. */
  private close = (): void => {
    this.dialog.close()
    element('#show-cookies').focus()
  }

  /** Read the cookies again after a request, another panel, or this window changed them. */
  private handleStorageChange = (changes: Record<string, chrome.storage.StorageChange>): void => {
    const key = this.isPrivate() ? COOKIE_KEYS.private : COOKIE_KEYS.normal
    if (this.dialog.open && changes[key]) void this.refresh()
  }

  /** Show the current cookies, or an error when the background script cannot read them. */
  private async refresh(): Promise<void> {
    const revision = ++this.refreshRevision
    try {
      const cookies = await listCookies(this.isPrivate())
      if (revision !== this.refreshRevision) return
      this.list.replaceChildren(...cookies.map(this.createItem))
      this.empty.hidden = cookies.length > 0
      this.clearButton.disabled = cookies.length === 0
      this.error.hidden = true
    } catch (error) {
      if (revision !== this.refreshRevision) return
      this.clearButton.disabled = false
      this.showError(error)
    }
  }

  /** Build the row of one cookie. Server text is added as plain text. */
  private createItem = (cookie: SavedCookie): HTMLLIElement => {
    const template = element<HTMLTemplateElement>('#cookie-item-template')
    const fragment = template.content.cloneNode(true) as DocumentFragment
    const item = fragment.querySelector<HTMLLIElement>('li')!
    const title = cookie.name || '(no name)'
    item.querySelector('[data-cookie-name]')!.textContent = title
    const value = item.querySelector<HTMLElement>('[data-cookie-value]')!
    value.textContent = cookie.value || '(empty)'
    value.title = cookie.value
    item.querySelector('[data-cookie-details]')!.textContent = cookieDetails(cookie)
    const remove = item.querySelector<HTMLButtonElement>('button')!
    remove.setAttribute('aria-label', `Delete cookie ${title} for ${cookie.domain}${cookie.path}`)
    remove.addEventListener('click', () => void this.delete(cookie, remove))
    return item
  }

  /** Delete one cookie. The row stays when the deletion fails. */
  private async delete({domain, path, name}: SavedCookie, button: HTMLButtonElement): Promise<void> {
    button.disabled = true
    try {
      await deleteCookie(this.isPrivate(), {domain, path, name})
      await this.refresh()
    } catch (error) {
      button.disabled = false
      this.showError(error)
    }
  }

  /** Delete every cookie in the list. */
  private clear = async (): Promise<void> => {
    this.clearButton.disabled = true
    try {
      await clearCookies(this.isPrivate())
      await this.refresh()
    } catch (error) {
      this.clearButton.disabled = false
      this.showError(error)
    }
  }

  /** Show why an operation failed. */
  private showError(error: unknown): void {
    this.error.textContent = error instanceof Error ? error.message : 'Could not read the saved cookies.'
    this.error.hidden = false
  }
}
