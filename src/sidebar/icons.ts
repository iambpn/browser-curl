/** Stroked 24x24 icons for buttons in the sidebar. */

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/** Paths of the trash can. Use it for buttons that delete one item. */
export const TRASH_ICON = ['M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6m4-6v6'] as const

/** Build a decorative icon from stroked paths. Screen readers use the button label instead. */
export function icon(paths: readonly string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG_NAMESPACE, 'svg')
  const attributes = {
    width: '15', height: '15', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false'
  }
  for (const [name, value] of Object.entries(attributes)) svg.setAttribute(name, value)
  for (const definition of paths) {
    const path = document.createElementNS(SVG_NAMESPACE, 'path')
    path.setAttribute('d', definition)
    svg.append(path)
  }
  return svg
}
