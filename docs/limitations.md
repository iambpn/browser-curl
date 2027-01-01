# Limitations

browsercurl runs inside your browser, so the browser controls some parts of every request. This page lists what browsercurl cannot do, and what you can do instead.
For normal use, see the [User guide](user-guide.md).

## Requests

| Limitation | What to do |
| --- | --- |
| Only `http://` and `https://` addresses work. WebSocket and gRPC do not work. | Use another tool for these protocols. |
| A request stops after 30 seconds. This time includes redirects, uploads, and the response body. You cannot change it. | Use cURL for slow requests. |
| GET and HEAD requests do not send a body. | Use another method if the server permits it. |
| The method list has GET, POST, PUT, PATCH, DELETE, HEAD, and OPTIONS. | Import a cURL command to use another method. |
| The browser always checks HTTPS certificates. You cannot turn the check off. | Make your computer or browser trust the certificate. |
| The browser selects the HTTP version, the TLS settings, and the proxy. | Change the proxy in your browser or system settings. |
| In Chromium, requests to the same host and port start one after another. A request waits until the earlier one receives its response headers. | Wait for a slow request, or cancel it. The wait counts toward the 30 seconds. |
| **Form-data** bodies need Chrome or Edge 140, or Firefox 133, or a later version. | Update your browser, or use a different body format. |

## Headers

- **Headers that you cannot set:** The browser sets Host, Connection, Content-Length, Accept-Encoding, Transfer-Encoding, and a few similar headers. If you enter one, browsercurl does not send your value. A note in the response names the header.
- **Headers that you cannot turn off:** Host, Connection, Content-Length, Cache-Control, and Pragma always stay.
- **Headers that you cannot see:** The **Request** tab does not show Host, Connection, Content-Length, Pragma, and Cache-Control, because the browser does not report them.

## Cookies

- **Browser cookies are not used.** A site can show you as logged in while browsercurl gets a "not logged in" response. Send the login request in browsercurl, or add a **Cookie** header.
- **One login for each site.** All collections share the saved cookies, so you cannot stay logged in as two users on the same site.
- **You cannot edit a saved cookie.** You can view and delete saved cookies. To send another value, add a **Cookie** header to the request.
- **Session cookies are deleted when the extension updates or reloads.** A session cookie is a cookie without an expiry date. Log in again after an update.
- **A cookie can be missing in rare cases.** This happens if the browser reports a response too late, or if saving fails. A note in the response tells you to send the request again.

## Redirects

- **Login headers stay on the first server.** browsercurl does not send the Cookie header that you entered, your Authorization header, or your **Authorization** tab API key to another host or port. Only the **Keep authorization on another host** setting changes this, for Authorization. See [Headers after a redirect](user-guide.md#headers-after-a-redirect).
- **A `www` address is another host.** If `example.com` redirects to `www.example.com`, the Cookie header that you entered is not sent. A saved cookie is sent only if it is valid for both hosts. Enter the final address in the URL field.
- **Redirects that leave and come back can lose headers.** Some logins redirect to another host and then back to the first one. browsercurl does not send the removed headers again. A note in the response names them.
- **Other headers can go to another server.** This includes a secret that you enter in the **Headers** tab, such as in `X-Api-Key`. Enter API keys in the **Authorization** tab instead.
- **The body of a redirect is not available.** If you turn off **Follow redirects**, you see the status, the headers, and the target address.
- **The Request tab shows only the first request.** It does not show the requests that follow a redirect. **Final URL** shows where the redirects ended.

## URLs

- The browser always encodes spaces, quotes, `<`, `>`, and letters such as é. You cannot turn this off.
- Characters such as `{`, `|`, and a single `%` are sent in the query as you enter them. If the server rejects them, enter the code instead, such as `%7B` or `%25`.
- A plus sign in the query stays a plus sign, and many servers read it as a space. To send a real plus sign, enter `%2B`.
- A parameter without a value gets an equals sign. For example, `?flag` is sent as `?flag=`.
- The text after `#` is not sent. To send `#` in a query value, enter the value in the **Params** tab.
- A URL cannot contain a username and password, such as `https://user:password@example.com`. Use **Basic auth** in the **Authorization** tab.

## Responses

- browsercurl shows a response only after the complete body arrives. A stream that does not end, such as server-sent events, stops with a timeout.
- Images, PDFs, and other files that are not text are not shown. You cannot save them from browsercurl.
- Text is read as UTF-8. Text in another encoding can show wrong characters.
- Large responses are cut off. See [Response limits](user-guide.md#response-limits).

## cURL import

The import reads the method, URL, headers, cookies, Basic credentials, and body. A warning names each option that browsercurl does not use.

- **Form uploads (`-F`) are not imported.** Create the fields in **Body → Form-data**.
- **Files (`-d @body.json`) are not read.** The body contains the text `@body.json`. Replace it with the content of the file.
- **Connection options are not used.** Examples are `-k`, `--proxy`, and `--max-time`.
- **`-L` is not needed.** browsercurl follows redirects by default.
- **Shell variables are not replaced.** `$TOKEN` stays as text, without a warning. Enter the value yourself.
- **Only the first URL is imported.** Other URLs in the same command are dropped without a warning.

## Postman import

A warning lists the parts that browsercurl drops or cannot use, except path variables.

- **Scripts** do not run and are dropped.
- **Authorization** supports Bearer, Basic, and API key. Other types, such as OAuth 2.0, change to **No auth**.
- **GraphQL and file bodies** are dropped.
- **Other methods**, such as PROPFIND, change to GET.
- **Path variables** are not supported. The URL keeps text such as `:id`, but the value is dropped without a warning. Replace `:id` with the value or with `{{id}}`.
- **Variable values** go into the `imported` fork, but the export does not include them. See [Environments](collections.md#environments).

### Protocol settings that are not applied

browsercurl keeps these settings for the export, but they do not change the request:

| Postman setting | Reason |
| --- | --- |
| `strictSSL` | The browser always checks certificates. |
| `protocolVersion` | The browser selects the HTTP version. |
| `tlsPreferServerCiphers`, `tlsDisabledProtocols`, `tlsCipherSelection` | The browser controls encryption. |
| `insecureHTTPParser` | The browser reads HTTP responses itself. |
| `disableBodyPruning` | GET and HEAD requests do not send a body. |
| `disableUrlEncoding` | The browser always encodes spaces, quotes, and letters such as é. Other text is sent as you enter it. |

Requests inherit the settings of imported folders and collections. You can change the settings of a request, but not those of a folder or collection.

### Differences from Postman

The same request can act differently in browsercurl after a redirect:

| Case | browsercurl | Postman |
| --- | --- | --- |
| Default maximum number of redirects | 20 | 10 |
| **Authorization** tab API key header, after a redirect to another host | Not sent | Sent |
| Referer header for another host | The previous address without its query | The complete previous address |
| Referer header if you did not enter one | Not added | Added |

## Storage

- Drafts, collections, history, and cookies are saved without encryption in your browser profile. They include tokens, passwords, and API keys. Anyone who can use your browser profile can read them.
- Exported Postman files contain the saved credentials. Check a file before you share it.
- browsercurl does not sync between devices. To move a collection, export it and import the file on the other device.
- Removing the extension deletes all saved data. Export your collections first.
- Automatic disk sync works only in Chrome and Edge.
