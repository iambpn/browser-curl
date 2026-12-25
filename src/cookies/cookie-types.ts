/** Plain cookie data that the background script and the sidebar exchange. */

/** The values that identify one cookie in a jar. A new cookie with the same values replaces the old one. */
export interface CookieId {
  domain: string
  path: string
  name: string
}

/** One cookie in a jar, for display. */
export interface SavedCookie extends CookieId {
  value: string
  /** True when only the exact host receives the cookie. False when its subdomains receive it too. */
  isHostOnly: boolean
  isSecure: boolean
  isHttpOnly: boolean
  /** The end of the cookie in milliseconds since 1970. Missing for a session cookie. */
  expiresAt?: number
}

/**
 * Use list-cookies to read a jar, delete-cookie to remove one cookie, and clear-cookies to empty a jar.
 * isPrivate selects the jar of the private windows.
 */
export type CookieMessage =
  | {type: 'list-cookies'; isPrivate: boolean}
  | {type: 'delete-cookie'; isPrivate: boolean; cookie: CookieId}
  | {type: 'clear-cookies'; isPrivate: boolean}

/** The answer to a cookie message. cookies is set only for list-cookies. */
export interface CookieAnswer {
  cookies?: SavedCookie[]
  error?: string
}

/**
 * The storage keys of the cookie jars.
 * normal holds the cookies of normal windows, in local storage with an expiry date and in session storage without one.
 * private holds all cookies of private windows, only in session storage.
 */
export const COOKIE_KEYS = {normal: 'browsercurl.cookies', private: 'browsercurl.privateCookies'} as const
