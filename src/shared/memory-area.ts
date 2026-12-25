/** A storage area in the memory of one page. Its data is gone when the page closes, and it never reaches the disk. */
import type {StorageArea} from './storage'

/** Changed keys with their old and new values, in the shape of an extension storage event. */
export type StorageChanges = Record<string, {oldValue?: unknown; newValue?: unknown}>

/** Create an empty area. changed runs after each write or removal, before that operation resolves. */
export function createMemoryArea(changed: (changes: StorageChanges) => void): StorageArea {
  const values = new Map<string, unknown>()
  return {
    /** Return copies, so that callers cannot change the stored values. */
    async read(keys) {
      const items: Record<string, unknown> = {}
      for (const key of keys === null ? values.keys() : [keys]) {
        if (values.has(key)) items[key] = structuredClone(values.get(key))
      }
      return items
    },
    /** Store copies of all given values. */
    async write(items) {
      const changes: StorageChanges = {}
      for (const [key, value] of Object.entries(items)) {
        const newValue = structuredClone(value)
        changes[key] = {oldValue: values.get(key), newValue}
        values.set(key, newValue)
      }
      changed(changes)
    },
    /** Delete the given keys. Missing keys are ignored. */
    async remove(keys) {
      const changes: StorageChanges = {}
      for (const key of [keys].flat()) {
        if (!values.has(key)) continue
        changes[key] = {oldValue: values.get(key)}
        values.delete(key)
      }
      changed(changes)
    }
  }
}
