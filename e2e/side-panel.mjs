/**
 * Control the browser's real side panel. Playwright does not report side panels as pages,
 * so this file connects to them through the Chrome DevTools Protocol.
 */
import {expect} from '@playwright/test'

/** Browser callback: replace the text of a field like user input does. */
function fillField({selector, value}) {
  const field = document.querySelector(selector)
  field.value = value
  field.dispatchEvent(new Event('input', {bubbles: true}))
}

/** Browser callback: click a control that the user can see. */
function clickControl(selector) {
  const control = document.querySelector(selector)
  if (!control?.checkVisibility()) throw new Error(`Not visible: ${selector}`)
  control.click()
}

/** Browser callback: return the text and the value of each matching element, and whether the user can see it. */
function readElements(selector) {
  return Array.from(document.querySelectorAll(selector), (node) => ({
    text: node.textContent, value: node.value, isVisible: node.checkVisibility()
  }))
}

/** Browser callback: check that the sidebar ran its scripts and restored its draft. */
function isRestored() {
  const root = document.querySelector('#root')
  return Boolean(document.readyState === 'complete' && root && !root.inert)
}

/** One open side panel. */
export class SidePanel {
  targetId
  session
  targetSession
  pending = new Map()
  nextId = 1

  /** Use a protocol session of the browser. connect() must run before any other call. */
  constructor(session, targetId) {
    this.session = session
    this.targetId = targetId
  }

  /** Attach to the panel and wait until it restored its draft. */
  async connect() {
    this.session.on('Target.receivedMessageFromTarget', this.receive)
    const {sessionId} = await this.session.send('Target.attachToTarget', {targetId: this.targetId, flatten: false})
    this.targetSession = sessionId
    await expect.poll(() => this.evaluate(isRestored)).toBe(true)
  }

  /** Settle the call that a protocol message answers. */
  receive = ({sessionId, message}) => {
    if (sessionId !== this.targetSession) return
    const {id, result, error} = JSON.parse(message)
    const call = this.pending.get(id)
    if (!call) return
    this.pending.delete(id)
    if (error) call.reject(new Error(error.message))
    else call.resolve(result)
  }

  /** Run a function inside the panel and return its result. */
  async evaluate(callback, argument) {
    const id = this.nextId
    this.nextId += 1
    const call = Promise.withResolvers()
    this.pending.set(id, call)
    const expression = `(${callback})(${JSON.stringify(argument)})`
    const params = {expression, awaitPromise: true, returnByValue: true, userGesture: true}
    const message = JSON.stringify({id, method: 'Runtime.evaluate', params})
    await this.session.send('Target.sendMessageToTarget', {sessionId: this.targetSession, message})
    const {result, exceptionDetails} = await call.promise
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }

  /** Replace the text of a field. */
  fill(selector, value) {
    return this.evaluate(fillField, {selector, value})
  }

  /** Click a visible control. */
  click(selector) {
    return this.evaluate(clickControl, selector)
  }

  /** Return the text of each matching element that the user can see. */
  async texts(selector) {
    const elements = await this.evaluate(readElements, selector)
    return elements.filter(({isVisible}) => isVisible).map(({text}) => text)
  }

  /** Return the value of the first matching field. */
  async value(selector) {
    const [field] = await this.evaluate(readElements, selector)
    return field.value
  }

  /** Send one address and wait for its response. */
  async send(address) {
    await this.fill('#request-url', address)
    await this.click('#send-request')
    await expect.poll(() => this.texts('#response-stats')).toHaveLength(1)
  }

  /** Close the panel and wait until its page is gone. */
  async close() {
    await this.session.send('Target.closeTarget', {targetId: this.targetId})
    /** Check that the browser removed the page of the panel. */
    const isGone = async () => {
      const {targetInfos} = await this.session.send('Target.getTargets')
      return !targetInfos.some(({targetId}) => targetId === this.targetId)
    }
    await expect.poll(isGone).toBe(true)
  }
}
