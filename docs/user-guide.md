# User guide

For the first steps, see [Usage](../README.md#usage). For saved requests and variables, see [Collections and environments](collections.md).

## Request editor

Set the HTTP method, URL, query parameters, headers, and body. Keep disabled rows for later use.
Press **Ctrl+Enter** or **Command+Enter** to send the request.
Select **Clear** to empty the editor and visible response. Saved history and running requests remain available.

### Request body

In the **Body** tab, choose one of these formats:

- **JSON** or **Text:** Enter the body in the editor.
- **URL-encoded:** Add a row for each form field.
- **Form-data:** Add a row for each form field. Set a row to **File** to upload one or more files.

GET and HEAD requests do not send a body.
A Content-Type in the **Headers** tab overrides the default value for each format except **Form-data**. For **Form-data**, browsercurl always sets the Content-Type.

browsercurl remembers only the names of the selected files. When you reopen a request, select the files again before you send it.

### Authorization

Use Bearer tokens, Basic auth, API keys in headers or query parameters, or a custom Authorization header.

### Request settings

Open the **Settings** tab to change how one request is sent:

- **Follow redirects:** Turn this off to stop at a redirect and see its status and target address.
- **Maximum redirects:** Set how many redirects to follow before the request stops. The default is 20.
- **Keep the original method:** Repeat the method and body after a redirect.
- **Keep authorization on another host:** Send the Authorization header again after a redirect to another host, port, or protocol. This can expose your token to another server.
- **Remove the referrer on redirect:** Send your Referer header only with the first request.
- **Encode the URL:** Turn this off to send query parameters as you enter them. The browser still encodes spaces, quotes, and letters such as é.
- **Turn off automatic headers:** Select headers that the browser must not send. Host, Connection, Content-Length, Cache-Control, and Pragma always stay.

A request inherits the settings of its imported folders and collection. Its own values override them.
The tab marks imported settings that a browser extension cannot use, such as `strictSSL`, as **not applied**.

### Headers after a redirect

After a redirect to another host or port, browsercurl does not send these headers:

- Your Cookie header.
- Your Authorization header, unless **Keep authorization on another host** is on.
- An API key header from the **Authorization** tab.

A note in the response names the headers that were not sent. Other headers that you enter are still sent.
A Referer header that you enter changes to the previous address. For another host, this address has no query.

### cURL import

Paste a command into the URL field to fill the editor. Review import warnings and select **Undo** to restore the earlier values.

## Background requests

Requests keep running after the panel closes. Reopen the panel to view the result or cancel a running request.

## Response viewer

Inspect status, headers, size, and duration. Switch between raw text and formatted JSON, then copy the result. You can resize the response area.

### Request tab

The **Request** tab shows the method, URL, headers, and body that were sent.
The headers come from the browser, so they include headers that the browser adds, such as User-Agent, Accept-Language, and Accept-Encoding.
The browser does not report Host, Connection, Content-Length, Pragma, and Cache-Control, so the tab does not show them.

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

Drafts, collections, credentials, and the newest 100 history entries stay on this device. Optional disk sync exports collections to your chosen folder.
Delete a history entry to remove its request and response. Removing the extension deletes its local data.

HTTP/HTTPS access lets the extension send requests without web page CORS restrictions. The `storage` and `unlimitedStorage` permissions support local data.
The extension does not inject content scripts.

Chromium network rules and Firefox's blocking `webRequest` listener set request headers. The browser controls Host, Content-Length, and Connection.
The `webRequest` permission lets the extension read the headers that the browser sends for its own requests, for the **Request** tab. In Chromium, this permission only observes requests and cannot change them.
The extension removes the browser's Origin header unless you set one.
