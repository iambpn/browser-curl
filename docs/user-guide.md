# User guide

For the first steps, see [Usage](../README.md#usage). For saved requests and variables, see [Collections and environments](collections.md).
For what browsercurl cannot do, see [Limitations](limitations.md).

## Request editor

Set the HTTP method, URL, query parameters, headers, and body. Keep disabled rows for later use.
Press **Ctrl+Enter** or **Command+Enter** to send the request.
Select **Clear** to empty the editor and visible response. Saved history and running requests remain available.

A request stops after 30 seconds. browsercurl does not use the cookies of your browser. It keeps its own, see [Cookies](#cookies).

### Query parameters

The URL field and the **Params** tab show the same parameters. browsercurl sends the text as you enter it, like Postman:

| You enter in **Params** | Sent |
| --- | --- |
| `a&b` | `a%26b` |
| `a%26b` | `a%26b` |
| `user name` | `user%20name` |
| `user+name` | `user+name` |
| `{x}` | `{x}` |

browsercurl encodes only `&`, `#`, line breaks, tabs, and `=` in a parameter name. The browser encodes spaces, quotes, `<`, `>`, and letters such as é.
To send the text `%26` itself, enter `%2526`.

An API key that you add to the query in the **Authorization** tab is always encoded completely.

### Request body

In the **Body** tab, choose one of these formats:

- **JSON** or **Text:** Enter the body in the editor. The editor shows JSON in colors, up to 30,000 characters.
- **URL-encoded:** Add a row for each form field.
- **Form-data:** Add a row for each form field. To upload one or more files, select **File** in the **Type** column.

GET and HEAD requests do not send a body, so the **Body** tab hides the editor for these methods. Your body returns when you select another method.
A Content-Type in the **Headers** tab overrides the default value for each format except **Form-data**. For **Form-data**, browsercurl always sets the Content-Type.

browsercurl remembers only the names of the selected files. When you reopen a request, select the files again before you send it.

### Authorization

Use Bearer tokens, Basic auth, API keys in headers or query parameters, or a custom Authorization header.
The value in this tab replaces a header or query parameter with the same name.

Enter an API key in this tab, not in the **Headers** tab. browsercurl then does not send the key to another server after a redirect.

### Request settings

Select the sliders icon at the right end of the tabs to open the **Settings** tab. There you can change how one request is sent:

- **Follow redirects:** Turn this off to stop at a redirect and see its status and target address.
- **Maximum redirects:** Set how many redirects to follow before the request stops with a message. The default is 20.
- **Keep the original method:** Repeat the method and body after a redirect. By default, a POST becomes a GET after a 301, 302, or 303 redirect.
- **Keep authorization on another host:** Send the Authorization header again after a redirect to another host, port, or protocol. This can expose your token to another server.
- **Remove the referrer on redirect:** Send your Referer header only with the first request.
- **Use saved cookies:** Turn this off to send no saved cookies and to save no cookies from the response. A Cookie header that you enter is still sent.
- **Turn off automatic headers:** Select headers that the browser must not send. A value that you enter in the **Headers** tab is still sent. Host, Connection, Content-Length, Cache-Control, and Pragma always stay.

Select **Save** to keep the settings in the collection. These settings are different from the extension settings behind the gear button.

A request inherits the settings of its imported folders and collection. Its own values override them.
The tab marks imported settings that a browser extension cannot use, such as `strictSSL`, as **not applied**.

### Headers after a redirect

A server can redirect your request to another server. browsercurl then removes the headers that can hold your login:

| Header that you enter | Same host and port | Another host or port |
| --- | --- | --- |
| Cookie, typed by you | Sent | Not sent |
| API key header from the **Authorization** tab | Sent | Not sent |
| Authorization | Sent, if the protocol stays the same | Not sent, unless **Keep authorization on another host** is on |
| Referer | Changes to the previous address | Changes to the previous address without its query |
| User-Agent | Sent | Sent |
| All other headers | Sent | Sent |

A redirect from `https` to `http` counts as another host. If a later redirect returns to the first server, the removed headers stay away.

A note in the response names the login headers that were not sent. The note also appears if the request fails after the redirect.
browsercurl still sends the saved cookies that match the new address. See [Cookies](#cookies).

If a request fails after a redirect because a login header is missing:

1. Read the note and **Final URL** in the response.
2. Check that you trust the server in **Final URL**.
3. Enter that address in the URL field and send the request again.

### cURL import

Paste a command into the URL field to fill the editor. Review import warnings and select **Undo** to restore the earlier values.
Some options, such as form uploads with `-F`, are not imported. See [cURL import limitations](limitations.md#curl-import).

## Cookies

browsercurl saves the cookies that responses set, and sends them with later requests to the same site. So you can send a login request and then use the session.
These cookies are separate from the cookies of your browser. browsercurl never sends, changes, or deletes a cookie of your browser.

- **View and delete:** Select the cookie button in the header to see all saved cookies. Delete one cookie, or select **Delete all**.
- **All collections share the cookies:** You cannot stay logged in as two users on the same site.
- **Your own Cookie header:** browsercurl sends it together with the saved cookies. If a name occurs in both, only the value that you entered is sent.
- **Redirects:** Each step of a redirect saves its cookies and sends the cookies that match its address.
- **Cookies without an expiry date:** They are deleted when the browser closes. They are also deleted when the extension updates or reloads. Closing the sidebar keeps them.
- **Local servers:** `localhost`, names that end in `.localhost`, and `127.0.0.1` can use Secure cookies over HTTP, as in browsers.

To turn the cookies off for one request, use **Use saved cookies** in the **Settings** tab.
Collection exports and synced files contain no saved cookies. A response that you save as an example leaves out its Set-Cookie headers.
Request history keeps the cookies that a request sent and received. To remove them, delete the history entry.

## Private windows

Allow browsercurl in private windows in the extension settings of your browser first.

- **Cookies:** Private windows share their own cookies. They never mix with the cookies of normal windows, and browsercurl deletes them when the last private window closes.
- **History and draft:** Each sidebar in a private window has its own history and draft. browsercurl deletes both when you close that sidebar, also when the window stays open.
- **Running requests:** If you close the sidebar before a response arrives, the response is not saved.

Requests that you save in a collection are kept, also from a private window.

## Background requests

Requests keep running after the panel closes. Reopen the panel to view the result or cancel a running request. [Private windows](#private-windows) do not keep the result.

## Response viewer

Inspect status, headers, size, and duration. Switch between raw text and formatted JSON, then copy the result. JSON has colors, except for text longer than 200,000 characters. You can resize the response area.
**Final URL** shows the address that sent the response, after all redirects.

### Headers tab

The **Headers** tab shows the response headers, including each Set-Cookie value.
If a redirect set cookies, its values follow below a label, such as `Redirect 1 (302 from https://example.com/login):`.

For a redirect status without a Location header, browsercurl shows the status and headers. The browser does not provide the body of such a response.

### Request tab

The **Request** tab shows the method, URL, headers, and body that were sent.
The headers come from the browser, so they include headers that the browser adds, such as User-Agent, Accept-Language, and Accept-Encoding.
The browser does not report Host, Connection, Content-Length, Pragma, and Cache-Control, so the tab does not show them.
After a redirect, the tab still shows the first request.

When a send fails, such as for a timeout or a connection error, the Request tab is the only tab shown.

## Drafts and history

browsercurl restores unfinished drafts and keeps the latest 100 sent requests, including their responses or failures.
Select **History** to reopen a sent request. Select **Back to draft** to return to the earlier draft.

## Automatic disk sync

In Chrome or Edge, open **Settings → Automatic disk sync**. Choose a folder, enable sync, select collections, and select **Save sync settings**.

Saved changes automatically update one Postman v2.1 JSON file per collection. Select **Save** to include request edits. Sending requests does not save them.
Exports include saved credentials but no environment values. Disk edits never load into browsercurl, and deleting a collection leaves its file in place.

Sync continues after the sidebar closes. If an export fails, select **Retry** or choose the folder again if access is required.
Use manual collection export in Firefox.

## Response limits

- **Maximum response size:** Defaults to 10 MB. The permitted range is 1 to 100 MB. Larger responses stop at this limit and show a cutoff notice.
- **History body limit:** Defaults to 2 MB. The permitted range is 0 to 100 MB. Enter 0 to prevent history from saving response bodies.

For bodies above the history limit, history keeps the request, status, headers, and size. The sending panel still shows the live body up to the maximum response size.
Binary bodies, such as images and PDFs, are not displayed or saved in history.

## Storage and permissions

Drafts, collections, credentials, cookies, and the newest 100 history entries stay on this device. They are saved without encryption in your browser profile. Data from [private windows](#private-windows) is never written to the disk, except requests that you save in a collection. Optional disk sync exports collections to your chosen folder.
Delete a history entry to remove its request and response. Removing the extension deletes its local data.

HTTP/HTTPS access lets the extension send requests without web page CORS restrictions. The `storage` and `unlimitedStorage` permissions support local data.
The extension does not inject content scripts.

Chromium network rules and Firefox's blocking `webRequest` listener set request headers. The browser controls Host, Content-Length, and Connection.
The `webRequest` permission lets the extension read the headers that the browser sends and receives for its own requests. The **Request** tab, redirects, and cookies use them. In Chromium, this permission only observes requests and cannot change them.
The extension removes the browser's Origin header unless you set one.
