/** Steps that put a received cookie next to collection data, to prove that no collection file contains it. */
import {click, expectHidden, expectText, fill, send} from './panel-helpers.mjs'
import {expect} from './fixtures.mjs'

/** The cookie value to search for. It appears only in the Set-Cookie header, not in the address or the body. */
export const secretCookie = 'jar-secret-value'

/** Answer every request with the secret cookie. */
function respondWithSecretCookie(_received, response) {
  response.setHeader('Set-Cookie', `secret=${secretCookie}; Path=/; Max-Age=3600`)
  response.setHeader('X-Shown', 'yes')
  response.end('ok')
}

/** Receive the secret cookie, and send it with a second request. */
export async function receiveSecretCookie(panel, api) {
  api.respond = respondWithSecretCookie
  await fill(panel, '#request-url', `${api.origin}/secret`)
  await send(panel)
  await send(panel)
  expect(api.requests.at(-1).headers.cookie).toBe(`secret=${secretCookie}`)
}

/** Save the displayed response as an example, and save the request in a new collection. */
export async function saveWithExample(panel) {
  await click(panel, '#docs-tab')
  await fill(panel, '#example-name', 'Example')
  await click(panel, '#save-example')
  await click(panel, '#save-request')
  await fill(panel, '#save-request-name', 'Secret')
  await panel.locator('#save-collection').selectOption('new')
  await fill(panel, '#new-collection-name', 'Cookie API')
  await click(panel, '#confirm-save-as')
  await expectHidden(panel, '#save-as-dialog')
  await expectText(panel, '#collection-save-status', 'Request saved to collection.')
}
