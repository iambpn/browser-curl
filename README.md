# browsercurl

A REST API client in the browser sidebar for Chromium and Firefox. Send HTTP requests, import cURL commands, and inspect responses without leaving your browser.

[Get browsercurl for Chrome](https://chromewebstore.google.com/detail/epkhipffedmlolhnklnmmhbdmbljbnng) · [Get browsercurl for Firefox](https://addons.mozilla.org/en-US/firefox/addon/browsercurl/)

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/request-response.png" alt="A POST request with a JSON body and a formatted 201 Created response" width="320"><br><sub>Send a JSON request and inspect the response</sub></td>
    <td align="center"><img src="docs/screenshots/curl-import.png" alt="A pasted cURL command imported into the method, URL, and headers fields" width="320"><br><sub>Import a cURL command into the editor</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/history.png" alt="The request history dialog with four sent requests and their statuses" width="320"><br><sub>Reopen sent requests from history</sub></td>
    <td align="center"><img src="docs/screenshots/dark-mode.png" alt="The sidebar in dark mode with Bearer token authorization and a 200 OK response" width="320"><br><sub>Use dark mode and authorization</sub></td>
  </tr>
</table>

## Features

- **Request editor:** Set the method, URL, query parameters, headers, body, and authorization. Send JSON, text, or forms with files.
- **cURL import:** Paste a cURL command into the URL field to fill the editor.
- **Request settings:** Control redirects and automatic headers for each request. See [Request settings](docs/user-guide.md#request-settings).
- **Cookies:** Stay logged in between requests. The cookies are separate from the cookies of your browser. See [Cookies](docs/user-guide.md#cookies).
- **Collections:** Save requests in collections and nested folders, and search them by name or URL.
- **Descriptions and examples:** Describe your requests and save example responses. See [Descriptions and examples](docs/collections.md#descriptions-and-examples).
- **Postman compatibility:** Import Postman Collection v2.0 and v2.1 files, and export collections as v2.1 files. See [what the import keeps and drops](docs/collections.md#import-from-postman).
- **Environments:** Use variables such as `{{name}}` with different values for `local` and `staging`.
- **Response viewer:** Inspect the status, headers, body, size, and duration, and the request that was sent.
- **Background requests:** Keep requests running after the panel closes.
- **Drafts and history:** Restore unfinished drafts and reopen the latest 100 sent requests.
- **Automatic disk sync:** Export collections to a folder in Chrome or Edge.

## Install from the Chrome Web Store

browsercurl is available on the Chrome Web Store:

1. Open [browsercurl on the Chrome Web Store](https://chromewebstore.google.com/detail/epkhipffedmlolhnklnmmhbdmbljbnng).
2. Select **Add to Chrome**.
3. Review the permissions and confirm the installation.
4. Open Chrome's extensions menu and pin **browsercurl** for easy access.
5. Select the browsercurl toolbar icon to open the sidebar.

Chrome updates the extension automatically.

## Install from Firefox Add-ons

browsercurl is available on Firefox Add-ons. Mozilla signs this version, so it installs in standard Firefox Release:

1. Open [browsercurl on Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/browsercurl/).
2. Select **Add to Firefox**.
3. Review the permissions and confirm the installation.
4. Select the browsercurl toolbar icon to open the sidebar.

Firefox updates the add-on automatically.

To install a ZIP, XPI, or CRX file manually, see [Install release packages](docs/install-packages.md).

## Usage

1. Select the extension toolbar icon to open the sidebar.
2. Enter a URL or paste a cURL command into the URL field.
3. Set the method, parameters, headers, body, and authorization as needed.
4. Select **Send** to make the request and inspect its response. Request edits stay in the draft until you select **Save**.
5. Select **History** to reopen a sent request. Select **Back to draft** to return to the earlier draft.

Select **Save as** to keep a request in a collection, then **Collections** to open it again.

Select the gear button to change response limits. In Chrome or Edge, you can also set up automatic disk sync there. See the [user guide](docs/user-guide.md) for all controls.

### Before you start

- **Cookies:** browsercurl does not use the cookies of your browser. It saves the cookies of its own responses and sends them with later requests.
- **Redirects:** browsercurl does not send your login headers to another server by default. A note in the response names them.
- **API keys:** Enter them in the **Authorization** tab, so a redirect cannot send them to another server.
- **Timeout:** A request stops after 30 seconds.
- **Credentials:** Saved requests and exported files contain your tokens and passwords without encryption.

See [Limitations](docs/limitations.md) for everything that browsercurl cannot do.

## Storage and permissions

Drafts, collections, credentials, cookies, and history stay on this device. Optional disk sync exports collections to your chosen folder.
HTTP/HTTPS access lets the extension send requests without web page CORS restrictions. The extension does not inject content scripts.
See [Storage and permissions](docs/user-guide.md#storage-and-permissions) for each permission.

## Documentation

- [User guide](docs/user-guide.md): Requests, responses, history, disk sync, response limits, and permissions.
- [Collections and environments](docs/collections.md): Saved requests, variables, and Postman import and export.
- [Limitations](docs/limitations.md): What browsercurl cannot do, differences from Postman, and what to do instead.
- [Install release packages](docs/install-packages.md): Manual installation of ZIP, XPI, and CRX files.
- [Development](docs/development.md): Setup, local runs, builds, tests, and source layout.
- [Releasing](docs/releasing.md): Packaging, signing keys, and release steps.
