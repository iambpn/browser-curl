/** Color the JSON request body behind its text field. The field keeps native typing, undo, selection, and suggestions. */
import {jsonNodes} from '../shared/json-highlight'

/** Longer bodies stay plain, because the colors update on every key press and would slow down typing. */
const BODY_COLOR_LIMIT = 30_000

/**
 * Draw colored text behind a textarea whose own text is transparent.
 * The textarea and the colored text must share their font, padding, and wrapping styles.
 */
export class JsonBodyEditor {
  private colors = document.createElement('pre')
  private resizes: ResizeObserver

  /** Add the colored text to the field's container and follow typing, scrolling, and size changes. */
  constructor(private field: HTMLTextAreaElement, private isJson: () => boolean) {
    const layer = document.createElement('div')
    layer.className = 'json-colors'
    layer.setAttribute('aria-hidden', 'true')
    layer.append(this.colors)
    field.before(layer)
    field.addEventListener('input', this.refresh)
    field.addEventListener('scroll', this.align)
    this.resizes = new ResizeObserver(this.align)
    this.resizes.observe(field)
  }

  /** Update the colors after the text or the body format changes. Plain, disabled, and very long text has no colors. */
  refresh = (): void => {
    const text = this.field.value
    const hasColors = this.isJson() && !this.field.disabled && text !== '' && text.length <= BODY_COLOR_LIMIT
    this.field.classList.toggle('has-json-colors', hasColors)
    this.colors.replaceChildren(...(hasColors ? jsonNodes(text) : []))
    this.align()
  }

  /** Match the wrapping width without the scrollbar, and move the colored text with the field's scroll position. */
  private align = (): void => {
    this.colors.style.width = `${this.field.clientWidth}px`
    this.colors.style.transform = `translateY(${-this.field.scrollTop}px)`
  }

  /** Stop following size changes when the panel closes. */
  dispose(): void {
    this.resizes.disconnect()
  }
}
