/** Own the cookie jars in the background script: answer the cookie screen, and empty the private jar in time. */
import {CookieJar} from './cookie-jar.ts'
import {COOKIE_KEYS} from './cookie-types.ts'
import type {CookieAnswer, CookieMessage} from './cookie-types'
import {isExtensionPage} from '../shared/messaging.ts'
import {countPrivateWindows} from '../shared/private-windows.ts'
import {localArea, sessionArea} from '../shared/storage.ts'

/** The jar of the normal windows and the jar of the private windows. Cookies never move between them. */
export interface CookieJars {
  normal: CookieJar
  private: CookieJar
}

/** Create both jars. The private jar has no persistent area, so its cookies never reach the disk. */
export function createCookieJars(): CookieJars {
  return {
    normal: new CookieJar({session: sessionArea, persistent: localArea}, COOKIE_KEYS.normal),
    private: new CookieJar({session: sessionArea}, COOKIE_KEYS.private)
  }
}

/** Run the operation of one cookie message. */
async function answerCookieMessage(jars: CookieJars, message: CookieMessage): Promise<CookieAnswer> {
  const jar = message.isPrivate ? jars.private : jars.normal
  switch (message.type) {
    case 'list-cookies':
      return {cookies: await jar.list()}
    case 'delete-cookie':
      await jar.delete(message.cookie)
      return {}
    case 'clear-cookies':
      await jar.clear()
      return {}
  }
}

/** The error text for each cookie message that fails. */
const COOKIE_ERRORS = new Map<string, string>([
  ['list-cookies', 'Could not read the saved cookies. Close this window and try again.'],
  ['delete-cookie', 'Could not delete this cookie. Try again.'],
  ['clear-cookies', 'Could not delete the cookies. Try again.']
])

/** Create the listener that answers cookie messages from the extension's own pages. */
export function createCookieMessageHandler(jars: CookieJars) {
  /** Answer asynchronously, and leave every other message to its own listener. */
  function handleCookieMessage(
    message: CookieMessage,
    sender: chrome.runtime.MessageSender,
    respond: (answer: CookieAnswer) => void
  ): boolean {
    const error = COOKIE_ERRORS.get(message?.type)
    if (!error || !isExtensionPage(sender)) return false
    /** Report a failure without cookie values. */
    function failed(): void {
      respond({error})
    }
    void answerCookieMessage(jars, message).then(respond, failed)
    return true
  }
  return handleCookieMessage
}

/**
 * Empty the private jar when the last private window closes.
 * cancelPrivateRequests must stop the requests of private windows, so that a late response saves no cookie.
 * A check at startup and at the start of a private session covers a close that the background script missed.
 */
export function watchPrivateWindows(jar: CookieJar, cancelPrivateRequests: () => void): void {
  /** Report a failure without cookie values. */
  function reportFailure(error: unknown): void {
    console.error('Could not delete the cookies of the closed private windows.', error)
  }

  /** Empty the jar when no private window is open. */
  async function clearAfterLastWindow(): Promise<void> {
    if (await countPrivateWindows()) return
    cancelPrivateRequests()
    await jar.clear()
  }

  /** Empty the jar when the first window of a new private session opens. */
  async function clearBeforeFirstWindow(opened: chrome.windows.Window): Promise<void> {
    if (opened.incognito && await countPrivateWindows() === 1) await jar.clear()
  }

  chrome.windows.onRemoved.addListener(() => void clearAfterLastWindow().catch(reportFailure))
  chrome.windows.onCreated.addListener((opened) => void clearBeforeFirstWindow(opened).catch(reportFailure))
  void clearAfterLastWindow().catch(reportFailure)
}
