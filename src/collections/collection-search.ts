/** Find saved collections, folders, and requests by name or URL. */
import type {Collection, CollectionItem} from './collection-store.ts'

/** The tree items to show for a search, as sets of item IDs. */
export interface CollectionSearchResult {
  /** Matches, the containers around them, and everything inside a matching container. */
  visible: Set<string>
  /** Containers to open so that every match inside them can be seen. */
  expanded: Set<string>
}

/** Check a container's name, or a request's name and URL. The query must be in lower case. */
function matches(item: Collection | CollectionItem, query: string): boolean {
  const texts = 'editor' in item ? [item.editor.name, item.editor.url] : [item.name]
  return texts.some((text) => text.toLowerCase().includes(query))
}

/** Search all levels without regard to letter case. */
export function searchCollections(collections: readonly Collection[], text: string): CollectionSearchResult {
  const query = text.trim().toLowerCase()
  const result: CollectionSearchResult = {visible: new Set(), expanded: new Set()}
  /** Record one branch and return true when the item or anything inside it matches. */
  function visit(item: Collection | CollectionItem, isInsideMatch: boolean): boolean {
    const isMatch = matches(item, query)
    const isShown = isMatch || isInsideMatch
    let hasMatchInside = false
    if ('requests' in item) {
      for (const child of item.requests) {
        if (visit(child, isShown)) hasMatchInside = true
      }
    }
    if (isShown || hasMatchInside) result.visible.add(item.id)
    if (hasMatchInside) result.expanded.add(item.id)
    return isMatch || hasMatchInside
  }
  for (const collection of collections) visit(collection, false)
  return result
}

/** Return the IDs of a collection or folder and of every folder inside it. */
export function containerIds(container: Collection | CollectionItem): string[] {
  if (!('requests' in container)) return []
  const inner = container.requests.flatMap(containerIds)
  return [container.id, ...inner]
}
