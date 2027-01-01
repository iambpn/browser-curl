/**
 * The cookies that browsercurl responses set. They are separate from the cookies of the browser.
 * tough-cookie applies the browser rules for domains, paths, expiry, Secure, and name prefixes.
 */
import {Cookie, CookieJar as RuleJar, MemoryCookieStore} from 'tough-cookie'
import type {SerializedCookie} from 'tough-cookie'
import type {CookieId, SavedCookie} from './cookie-types'
import type {StorageArea} from '../shared/storage'

/** The longest life of a cookie, as in Chrome: 400 days, in milliseconds. */
const MAX_COOKIE_AGE_MS = 400 * 24 * 60 * 60 * 1000

/** A saved cookie as part of a Cookie header. name is empty for a cookie without a name. */
export interface CookiePair {
  name: string
  text: string
}

/** The storage areas of a jar. Without a persistent area, every cookie goes to the session area. */
export interface CookieAreas {
  session: StorageArea
  persistent?: StorageArea
}

/**
 * Read one Set-Cookie value, or return undefined for an invalid line.
 * Max-Age becomes a fixed date, because tough-cookie counts it from the last use of the cookie.
 */
function parseSetCookie(value: string, now: number): Cookie | undefined {
  const cookie = Cookie.parse(value, {loose: true})
  if (!cookie || (!cookie.key && !cookie.value)) return undefined
  const expiresAt = cookie.expiryTime(new Date(now))
  if (expiresAt === undefined || (expiresAt === Infinity && cookie.maxAge === null)) return cookie
  const latest = Math.min(expiresAt, now + MAX_COOKIE_AGE_MS)
  cookie.maxAge = null
  cookie.expires = new Date(Math.max(latest, 0))
  return cookie
}

/** Return true for a cookie with an expiry date. */
function hasExpiry(cookie: Cookie): boolean {
  return cookie.expires instanceof Date
}

/** Return true when the expiry date of a cookie is in the past. */
function isExpired(cookie: Cookie, now: number): boolean {
  return cookie.expires instanceof Date && cookie.expires.getTime() <= now
}

/** Convert a stored cookie into display data. */
function toSavedCookie(cookie: Cookie): SavedCookie {
  const saved: SavedCookie = {
    name: cookie.key, value: cookie.value, domain: cookie.domain ?? '', path: cookie.path ?? '/',
    isHostOnly: Boolean(cookie.hostOnly), isSecure: cookie.secure, isHttpOnly: cookie.httpOnly
  }
  if (cookie.expires instanceof Date) saved.expiresAt = cookie.expires.getTime()
  return saved
}

/**
 * One cookie jar in extension storage. Background use only.
 * Each operation reads the stored cookies again, because the browser can stop the background script at any time.
 * Operations run one after another, so two responses cannot overwrite each other's cookies.
 */
export class CookieJar {
  private pending: Promise<unknown> = Promise.resolve()
  private areas: CookieAreas
  private key: string

  /** Use the same key in each area of the jar. */
  constructor(areas: CookieAreas, key: string) {
    this.areas = areas
    this.key = key
  }

  /** Return the cookies to send to the address. Cookies with a longer path come first, as in a browser. */
  cookiesFor(url: URL): Promise<CookiePair[]> {
    /** Select the cookies that match the host, the path, and the protocol. */
    const select = async (): Promise<CookiePair[]> => {
      const jar = await this.load()
      const cookies = jar.getCookiesSync(url.href)
      return cookies.map((cookie) => ({name: cookie.key, text: cookie.cookieString()}))
    }
    return this.enqueue(select)
  }

  /**
   * Save the Set-Cookie values of a response from the address, and ignore each value that a browser would refuse.
   * Nothing is saved when the signal aborts before the cookies reach storage.
   */
  saveResponseCookies(url: URL, values: string[], signal: AbortSignal): Promise<void> {
    /** Add the cookies to the newest stored jar. */
    const save = async (): Promise<void> => {
      const jar = await this.load()
      const now = Date.now()
      for (const value of values) {
        const cookie = parseSetCookie(value, now)
        if (cookie) jar.setCookieSync(cookie, url.href, {ignoreError: true})
      }
      if (!signal.aborted) await this.store(jar)
    }
    return this.enqueue(save)
  }

  /** List the cookies for display, sorted by domain, path, and name. Expired cookies are left out. */
  list(): Promise<SavedCookie[]> {
    /** Read and sort the cookies. */
    const read = async (): Promise<SavedCookie[]> => {
      const cookies = await this.loadCookies()
      const saved = cookies.map(toSavedCookie)
      return saved.sort((first, second) =>
        first.domain.localeCompare(second.domain) || first.path.localeCompare(second.path) ||
        first.name.localeCompare(second.name))
    }
    return this.enqueue(read)
  }

  /** Delete one cookie. A missing cookie is not an error. */
  delete({domain, path, name}: CookieId): Promise<void> {
    /** Remove the cookie from the newest stored jar. */
    const remove = async (): Promise<void> => {
      const jar = await this.load()
      await jar.store.removeCookie(domain, path, name)
      await this.store(jar)
    }
    return this.enqueue(remove)
  }

  /** Delete every cookie without reading the stored data first, so that this also repairs a damaged jar. */
  clear(): Promise<void> {
    /** Remove the stored cookies from each area. */
    const removeAll = async (): Promise<void> => {
      await this.areas.session.remove(this.key)
      await this.areas.persistent?.remove(this.key)
    }
    return this.enqueue(removeAll)
  }

  /** Run an operation after the earlier ones. A failed operation does not block the next one. */
  private enqueue<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = this.pending.then(operation)
    /** Let the next operation run after a failure. */
    function allowNext(): void {}
    this.pending = result.catch(allowNext)
    return result
  }

  /** Read the stored cookies of both areas that did not expire. */
  private async loadCookies(): Promise<Cookie[]> {
    const now = Date.now()
    const cookies: Cookie[] = []
    for (const area of [this.areas.session, this.areas.persistent]) {
      const items = await area?.read(this.key)
      const stored = (items?.[this.key] ?? []) as SerializedCookie[]
      for (const data of stored) {
        const cookie = Cookie.fromJSON(data)
        if (cookie && !isExpired(cookie, now)) cookies.push(cookie)
      }
    }
    return cookies
  }

  /** Read the stored cookies into a jar that applies the cookie rules. */
  private async load(): Promise<RuleJar> {
    const store = new MemoryCookieStore()
    for (const cookie of await this.loadCookies()) await store.putCookie(cookie)
    return new RuleJar(store)
  }

  /** Write the cookies that did not expire. Cookies with an expiry date go to the persistent area. */
  private async store(jar: RuleJar): Promise<void> {
    const now = Date.now()
    const cookies = await jar.store.getAllCookies()
    const kept = cookies.filter((cookie) => !isExpired(cookie, now))
    const {session, persistent} = this.areas
    if (!persistent) return session.write({[this.key]: kept.map((cookie) => cookie.toJSON())})
    const expiring = kept.filter(hasExpiry)
    const sessionCookies = kept.filter((cookie) => !hasExpiry(cookie))
    await session.write({[this.key]: sessionCookies.map((cookie) => cookie.toJSON())})
    await persistent.write({[this.key]: expiring.map((cookie) => cookie.toJSON())})
  }
}
