/** The ⋯ menu for actions on one collection, folder, or saved request. */
import {icon} from './icons'

/** One menu entry. `isDestructive` marks an action that removes data. */
export interface MenuAction {
  label: string
  run: () => void
  isDestructive?: boolean
}

const MENU_PATHS = ['M5 12h.01M12 12h.01M19 12h.01']

/** The space in pixels between the menu and its button. */
const MENU_GAP = 4

/** The menu width in pixels. It matches the menu styles. */
const MENU_WIDTH = 150

/** The height in pixels of one entry. It matches the menu styles. */
const MENU_ITEM_HEIGHT = 30

/** The height in pixels of the menu's own padding and border. It matches the menu styles. */
const MENU_FRAME_HEIGHT = 10

/** Share one native popover between all rows. The browser closes it on Escape and on clicks outside. */
export class CollectionMenu {
  private menu = document.createElement('div')
  private opener: HTMLButtonElement | undefined
  private openerPosition: DOMRect | undefined

  /** Place the menu inside the modal dialog, because the browser blocks clicks outside an open modal. */
  constructor(dialog: HTMLDialogElement) {
    this.menu.id = 'collection-menu'
    this.menu.className = 'collection-menu'
    this.menu.popover = 'auto'
    this.menu.setAttribute('role', 'menu')
    this.menu.addEventListener('keydown', this.handleKey)
    this.menu.addEventListener('toggle', this.focusFirst)
    dialog.append(this.menu)
    dialog.addEventListener('scroll', this.handleScroll, true)
    dialog.addEventListener('close', this.close)
    window.addEventListener('resize', this.close)
  }

  /** Build the ⋯ button that opens the menu for one named item. */
  button(name: string, actions: readonly MenuAction[]): HTMLButtonElement {
    const button = document.createElement('button')
    const label = `More actions for ${name}`
    button.type = 'button'
    button.className = 'env-icon-button collection-more'
    button.title = 'More actions'
    button.setAttribute('aria-label', label)
    button.setAttribute('aria-haspopup', 'menu')
    button.append(icon(MENU_PATHS))
    button.popoverTargetElement = this.menu
    button.addEventListener('click', () => this.fill(button, label, actions))
    return button
  }

  /** Hide the menu and return focus to its button. */
  close = (): void => {
    if (this.menu.matches(':popover-open')) this.menu.hidePopover()
  }

  /** Close the menu when a scroll moves its button. A late event from an earlier scroll leaves the menu open. */
  private handleScroll = (): void => {
    const position = this.opener?.getBoundingClientRect()
    const isMoved = position?.top !== this.openerPosition?.top || position?.left !== this.openerPosition?.left
    if (isMoved) this.close()
  }

  /** Show this item's actions next to its button, or above the button when there is no room below. */
  private fill(button: HTMLButtonElement, label: string, actions: readonly MenuAction[]): void {
    const items = actions.map((action) => this.item(action))
    this.menu.replaceChildren(...items)
    this.menu.setAttribute('aria-label', label)
    const {clientWidth, clientHeight} = document.documentElement
    const rect = button.getBoundingClientRect()
    const height = actions.length * MENU_ITEM_HEIGHT + MENU_FRAME_HEIGHT
    const top = rect.bottom + MENU_GAP
    const bottom = clientHeight - rect.top + MENU_GAP
    const isAbove = top + height > clientHeight
    const largestRight = clientWidth - MENU_WIDTH - MENU_GAP
    const right = Math.min(clientWidth - rect.right, largestRight)
    this.opener = button
    this.openerPosition = rect
    this.menu.style.right = `${Math.max(MENU_GAP, right)}px`
    this.menu.style.top = isAbove ? 'auto' : `${top}px`
    this.menu.style.bottom = isAbove ? `${bottom}px` : 'auto'
  }

  /** Build one entry. The menu closes first, so the action can move focus. */
  private item({label, run, isDestructive}: MenuAction): HTMLButtonElement {
    const item = document.createElement('button')
    item.type = 'button'
    item.tabIndex = -1
    item.textContent = label
    item.setAttribute('role', 'menuitem')
    item.classList.toggle('is-destructive', Boolean(isDestructive))
    item.addEventListener('click', () => {
      this.close()
      run()
    })
    return item
  }

  /** Move focus into the menu after it opens. */
  private focusFirst = (event: Event): void => {
    const isOpen = (event as ToggleEvent).newState === 'open'
    if (isOpen) this.menu.querySelector('button')?.focus()
  }

  /** Move between entries with the arrow keys, Home, and End. Tab closes the menu. */
  private handleKey = (event: KeyboardEvent): void => {
    if (event.key === 'Tab') {
      this.close()
      return
    }
    const items = Array.from(this.menu.querySelectorAll('button'))
    const last = items.length - 1
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const targets: Record<string, number> = {
      ArrowDown: current === last ? 0 : current + 1,
      ArrowUp: current <= 0 ? last : current - 1,
      Home: 0,
      End: last
    }
    const target = targets[event.key]
    if (target === undefined) return
    event.preventDefault()
    items[target].focus()
  }
}
