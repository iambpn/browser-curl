/** Find private windows. The browser reports them only when the user allows the extension there. */

/** Return true when the current extension page belongs to a private window. */
export function isPrivateWindow(): Promise<boolean> {
  /** Resolve with the type of the window that shows this page. */
  function read(resolve: (isPrivate: boolean) => void, reject: (error: Error) => void): void {
    /** Check the callback-scoped runtime error before reading the window. */
    function finish(current: chrome.windows.Window): void {
      const error = chrome.runtime.lastError
      if (error) reject(new Error(error.message))
      else resolve(current.incognito)
    }
    chrome.windows.getCurrent(finish)
  }
  return new Promise(read)
}

/** Count the open private windows. */
export function countPrivateWindows(): Promise<number> {
  /** Resolve with the number of private windows. */
  function read(resolve: (count: number) => void, reject: (error: Error) => void): void {
    /** Check the callback-scoped runtime error before counting. */
    function finish(windows: chrome.windows.Window[]): void {
      const error = chrome.runtime.lastError
      if (error) reject(new Error(error.message))
      else resolve(windows.filter(({incognito}) => incognito).length)
    }
    chrome.windows.getAll(finish)
  }
  return new Promise(read)
}
