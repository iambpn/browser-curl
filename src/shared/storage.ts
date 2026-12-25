/**
 * Promise wrappers for the extension's storage areas.
 * The wrappers use callbacks, because the Firefox build uses the chrome namespace, which does not return promises.
 */

/**
 * The browser storage areas that the extension uses.
 * Use local for data that stays on the disk. Use session for data that the browser keeps in memory
 * and deletes when it closes or when the extension reloads.
 */
type AreaName = 'local' | 'session'

/** A place that stores values by key. A null key list reads every value. */
export interface StorageArea {
  read(keys: string | null): Promise<Record<string, unknown>>
  write(items: Record<string, unknown>): Promise<void>
  remove(keys: string | string[]): Promise<void>
}

/** Create the promise wrappers for one browser storage area. The area is not used before the first call. */
function browserStorageArea(areaName: AreaName): StorageArea {
  /** Read the given keys, or every key when keys is null. */
  function readArea(keys: string | null): Promise<Record<string, unknown>> {
    /** Resolve the storage read or report the browser's storage error. */
    function read(resolve: (items: Record<string, unknown>) => void, reject: (error: Error) => void): void {
      /** Check the callback-scoped runtime error before returning the stored values. */
      function finish(items: Record<string, unknown>): void {
        const error = chrome.runtime.lastError
        if (error) reject(new Error(error.message))
        else resolve(items)
      }
      chrome.storage[areaName].get(keys, finish)
    }
    return new Promise(read)
  }

  /** Write all given values in one storage operation. Resolve after the browser accepts them. */
  function writeArea(items: Record<string, unknown>): Promise<void> {
    /** Resolve only after the browser accepts the values, and surface storage failures. */
    function write(resolve: () => void, reject: (error: Error) => void): void {
      /** Read the callback-scoped runtime error after the write completes. */
      function finish(): void {
        const error = chrome.runtime.lastError
        if (error) reject(new Error(error.message))
        else resolve()
      }
      chrome.storage[areaName].set(items, finish)
    }
    return new Promise(write)
  }

  /** Delete one key or several keys. */
  function removeFromArea(keys: string | string[]): Promise<void> {
    /** Finish deletion only after storage confirms it. */
    function remove(resolve: () => void, reject: (error: Error) => void): void {
      /** Surface callback-scoped storage errors without reporting success. */
      function finish(): void {
        const error = chrome.runtime.lastError
        if (error) reject(new Error(error.message))
        else resolve()
      }
      chrome.storage[areaName].remove(keys, finish)
    }
    return new Promise(remove)
  }

  return {read: readArea, write: writeArea, remove: removeFromArea}
}

/** Data that stays on the disk until the user or the extension deletes it. */
export const localArea = browserStorageArea('local')

/** Data that the browser keeps in memory and deletes when it closes or when the extension reloads. */
export const sessionArea = browserStorageArea('session')

/** Read the given local storage keys, or every key when keys is null. */
export const readStorage = localArea.read

/** Write all given values to local storage in one operation. */
export const writeStorage = localArea.write

/** Delete one key or several keys from local storage. */
export const removeStorage = localArea.remove
