/** Run a chain of redirects through the background with a simulated network that reports responses like the browser does. */
import {createCookieJars} from '../../src/cookies/cookie-service.ts'
import {createHttpRequestHandlers} from '../../src/requests/http-runner.ts'
import {HTTP_REQUEST_PORT} from '../../src/requests/http-messages.ts'
import {extensionEvent, savedFixture, storageFixture} from './extension-storage.mjs'

/** Create an opaque redirect, which is what fetch() returns for a redirect that it does not follow. */
function opaqueRedirect() {
  return Object.defineProperty(new Response(null), 'type', {value: 'opaqueredirect'})
}

/**
 * Send one request through the background with scripted server answers.
 * Each step is a redirect report, a Response, or a function that returns one of them.
 * The function receives the fetch options and the options of the header rule runner.
 * The setCookies property of a Response holds the Set-Cookie values that the browser reports for it.
 * A Response with isUnreported gets no report.
 * Pass the storage of an earlier chain to keep its cookies.
 */
export function startChain(context, steps, request = {}, {storage = storageFixture(), isPrivate = false} = {}) {
  globalThis.chrome = storage.chrome
  const sent = []
  let options
  /** Record the header rules of each request and remember its redirect receiver. */
  function runner(_url, ruleHeaders, send, _record, runnerOptions) {
    options = {...runnerOptions, ruleHeaders}
    return send([])
  }
  /** Answer each request with the next step and record what was sent. */
  async function fetch(url, init) {
    const step = steps[sent.length]
    sent.push({
      url: url.href, method: init.method, body: init.body, headers: Object.fromEntries(init.headers),
      rules: Object.fromEntries(options.ruleHeaders), removed: options.removedHeaders, redirect: init.redirect,
      credentials: init.credentials
    })
    const answer = typeof step === 'function' ? await step(init, options) : step
    if (answer instanceof Response) {
      if (answer.isUnreported) return answer
      const headers = (answer.setCookies ?? []).map((value) => ['set-cookie', value])
      options.recordResponse({status: answer.status, statusText: answer.statusText, headers, isInternal: false})
      return answer
    }
    options.recordResponse({statusText: 'Found', headers: [['location', answer.location]], isInternal: false, ...answer})
    return opaqueRedirect()
  }
  context.mock.method(globalThis, 'fetch', fetch)
  const {handleHttpPort, handleControlMessage, cancelPrivateRequests} = createHttpRequestHandlers(runner, createCookieJars())
  const reply = Promise.withResolvers()
  const port = {
    name: HTTP_REQUEST_PORT,
    sender: {id: 'test-extension', url: 'chrome-extension://test-extension/sidebar/index.html'},
    onMessage: extensionEvent(), onDisconnect: extensionEvent(), postMessage: reply.resolve,
    /** Accept the background's disconnect after the reply. */
    disconnect() {}
  }
  handleHttpPort(port)
  const saved = savedFixture()
  const payload = {...saved.request, url: 'https://a.test/start', ...request}
  port.onMessage.emit({type: 'send', id: saved.id, editor: saved.editor, request: payload, isPrivate})
  return {storage, sent, result: reply.promise, handleControlMessage, cancelPrivateRequests, sender: port.sender, id: saved.id}
}
