/** Messages between the extension's own pages and its background script. */

/** Send one message to the background script and return its answer. Reject when the answer reports an error. */
export function askBackground<Answer extends {error?: string}>(message: object): Promise<Answer> {
  /** Await a trusted background response and expose messaging and storage failures. */
  function send(resolve: (answer: Answer) => void, reject: (error: Error) => void): void {
    /** Check the runtime error while it is available inside the callback. */
    function finish(answer: Answer | undefined): void {
      const messageError = chrome.runtime.lastError?.message
      const error = messageError ?? answer?.error
      if (error) reject(new Error(error))
      else if (!answer) reject(new Error('The background script did not respond. Try again.'))
      else resolve(answer)
    }
    chrome.runtime.sendMessage(message, finish)
  }
  return new Promise(send)
}

/** Return true only for messages from extension pages, such as the sidebar. */
export function isExtensionPage(sender: chrome.runtime.MessageSender | undefined): boolean {
  const extensionRoot = chrome.runtime.getURL('')
  const senderUrl = sender?.url ?? ''
  return sender?.id === chrome.runtime.id && senderUrl.startsWith(extensionRoot)
}
