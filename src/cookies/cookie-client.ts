/** Read and change the cookie jars from the sidebar. Only the background script accesses the stored cookies. */
import {askBackground} from '../shared/messaging'
import type {CookieAnswer, CookieId, SavedCookie} from './cookie-types'

/** List the cookies of the normal or the private jar. */
export async function listCookies(isPrivate: boolean): Promise<SavedCookie[]> {
  const answer = await askBackground<CookieAnswer>({type: 'list-cookies', isPrivate})
  return answer.cookies ?? []
}

/** Delete one cookie of the normal or the private jar. */
export async function deleteCookie(isPrivate: boolean, cookie: CookieId): Promise<void> {
  await askBackground<CookieAnswer>({type: 'delete-cookie', isPrivate, cookie})
}

/** Delete every cookie of the normal or the private jar. */
export async function clearCookies(isPrivate: boolean): Promise<void> {
  await askBackground<CookieAnswer>({type: 'clear-cookies', isPrivate})
}
