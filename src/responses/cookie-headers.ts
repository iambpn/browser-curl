/** Describe the cookies that the redirects of a response set. */
import type {RedirectCookies} from '../requests/http-messages'

/**
 * Format the Set-Cookie values of each redirect for the Headers tab.
 * A label above the values names the redirect, its status, and the address that set the cookies.
 */
export function formatRedirectCookies(redirects: RedirectCookies[] = []): string {
  const sections: string[] = []
  for (const {step, status, url, values} of redirects) {
    const lines = values.map((value) => `set-cookie: ${value}`)
    sections.push([`Redirect ${step} (${status} from ${url}):`, ...lines].join('\n'))
  }
  return sections.join('\n\n')
}
