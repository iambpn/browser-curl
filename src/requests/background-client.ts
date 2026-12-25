/** Send requests through the background script, which has host access and is not limited by CORS. */
import {HTTP_REQUEST_PORT} from './http-messages'
import {askBackground} from '../shared/messaging'
import type {
  HttpRequestPayload,
  HttpControlMessage,
  HttpResultMessage,
  UploadPart,
  HttpSendMessage
} from './http-messages'
import type {SentEditorState} from '../history/request-state'

/**
 * Send one request and wait for the complete response.
 * Closing the panel detaches this client. The background still stores the complete result, except for a private window.
 */
export function sendThroughBackground(
  request: HttpRequestPayload,
  editor: SentEditorState,
  id: string,
  isPrivate: boolean,
  multipart?: Uint8Array
): Promise<HttpResultMessage> {
  /** Connect a port for this request and settle the promise with its first result. */
  function connectRequestPort(
    resolve: (response: HttpResultMessage) => void,
    reject: (error: Error) => void
  ): void {
    const port = chrome.runtime.connect({name: HTTP_REQUEST_PORT})
    let isSettled = false

    /** Remove listeners after the request ends, so a late event cannot change the result. */
    function finish(): void {
      isSettled = true
      port.onMessage.removeListener(handleResult)
      port.onDisconnect.removeListener(handleDisconnect)
    }

    /** Resolve with the background's complete response or saved failure. */
    function handleResult(message: HttpResultMessage): void {
      if (isSettled) return
      finish()
      resolve(message)
    }

    /** Reject if the background script closes the port without a result. */
    function handleDisconnect(): void {
      if (isSettled) return
      finish()
      const lastError = chrome.runtime.lastError?.message
      reject(new Error(lastError ?? 'The background script stopped before the request finished.'))
    }

    port.onMessage.addListener(handleResult)
    port.onDisconnect.addListener(handleDisconnect)
    const message: HttpSendMessage = {type: 'send', id, editor, request, isPrivate}
    try {
      if (multipart) {
        message.multipartBytes = multipart.byteLength
        sendUpload(port, multipart)
      }
      port.postMessage(message)
    } catch (error) {
      finish()
      port.disconnect()
      reject(error instanceof Error ? error : new Error('Could not send the request.'))
    }
  }

  return new Promise(connectRequestPort)
}

/** Keep each encoded upload message below Chromium’s 64 MiB port limit. */
function sendUpload(port: chrome.runtime.Port, bytes: Uint8Array): void {
  const size = 3 * 1024 * 1024
  for (let offset = 0; offset < bytes.length; offset += size) {
    const part = bytes.subarray(offset, offset + size)
    const message: UploadPart = {type: 'upload', data: part.toBase64()}
    port.postMessage(message)
  }
}

/** Cancel by saved ID or delete history through the background's serialized operations. */
export async function controlSavedRequest(message: HttpControlMessage): Promise<void> {
  await askBackground(message)
}
