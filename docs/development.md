# Development

Set up the project, run it locally, and test your changes. To create packages or publish a release, see [Releasing](releasing.md).

## Requirements

- Node.js 22.12 or later, as required by the installed Extension.js version.
- pnpm 12.4.1, as specified in `package.json`.
- The browser you want to use for local development.

## Setup

Install the project package manager if needed:

```bash
npm install --global pnpm@12.4.1
```

Clone the repository and install the locked dependencies:

```bash
git clone https://github.com/iambpn/browser-curl.git
cd browser-curl
pnpm install --frozen-lockfile
```

## Run locally

Start development mode with automatic reloads:

```bash
pnpm dev
```

The default browser is Chromium. To use Firefox, run:

```bash
pnpm dev --browser=firefox
```

Browser profiles and parser assets are configured in `extension.config.js`. Stop the development command with **Ctrl+C** when finished.

## Build and preview

Build production files for each browser:

```bash
pnpm build           # Chromium: dist/chromium/
pnpm build:firefox   # Firefox: dist/firefox/
```

The package also defines `build:chrome` and `build:edge` scripts for those browser targets.
A local Firefox build is unsigned. See [Mozilla's signing guide](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/) before distributing it for normal installation.

Preview an existing production build:

```bash
pnpm preview
pnpm preview --browser=firefox
```

The build compresses the Bash grammar as `tree-sitter-bash.wasm.gz`.
The sidebar loads and decompresses this asset only during cURL import. The parser JavaScript and WebAssembly files ship inside the extension.

## Clean generated files

Preview the folders that cleanup will remove:

```bash
pnpm clean:dry-run
```

Stop development and test commands before cleaning. Then remove the generated folders:

```bash
pnpm clean
```

Cleanup removes these folders when present:

- `dist/`: Browser builds, release ZIP/XPI/CRX files, and development browser profiles.
- `.playwright/`: Test reports and failure output.
- `coverage/`: Generated test coverage reports.
- `.extension-js/`: Local Extension.js session state.

Keep copies of release packages you still need before cleaning.
Cleanup preserves `.keys/`, `node_modules/`, source files, and project configuration. The Chrome signing key stays available for future packages.
The script removes symbolic links at generated-folder paths without following them to other directories.

## Checks and tests

Run the TypeScript check and unit tests:

```bash
pnpm exec tsc --noEmit
pnpm test
```

Unit tests cover request building, cURL parsing, header handling, storage, response formatting, and size settings.

Run the simulated browser workflows with Google Chrome installed:

```bash
pnpm test:browser
```

Set `CHROME_BINARY` if Chrome uses a different executable name or path.
This suite runs the production bundles with simulated extension APIs and network responses. It does not test real header rewriting, Web Locks, or service worker lifetimes.

Install Playwright's full Chromium browser and run the real extension end-to-end tests:

```bash
pnpm exec playwright install chromium --no-shell
pnpm test:e2e
```

The e2e suite builds and loads the unpacked extension in temporary browser profiles.
It tests real extension APIs, storage, background workers, clipboard access, and HTTP requests to a local server.
Coverage includes drafts, history, cancellation, timeouts, header rules, response limits, keyboard controls, resizing, and cURL import.
Parser tests also check loading on demand, grammar size, reuse, and preserved drafts when the grammar is missing or corrupt.

Each test closes its browser and server and removes its temporary profile. Failure reports stay in the ignored `.playwright/` directory.
The suite opens the sidebar document as an extension tab. Only the private window tests use the browser's native side panel, because extension pages cannot open as tabs in a private window.
It does not cover Firefox runtime behavior, external services, HTTPS certificates, or store signing. The real timeout test takes about 30 seconds.

Run the cookie checks in a real, headless Firefox:

```bash
FIREFOX_BINARY=/path/to/firefox pnpm test:firefox
```

The default binary is the `firefox` command. The checks take about two minutes. They use a new profile and a local server.
They check that the saved cookies and the cookies of the browser stay apart, and that private windows leave nothing behind.
Pull requests do not run these checks automatically, so run them before you change how requests or cookies work.

## Source layout

```text
src/
  background.ts  Browser events and background startup
  collections/   Collection snapshots and local storage
  cookies/       Saved cookies, their rules and storage, and the messages of the cookie screen
  env/           Collection variables, their values, and name suggestions
  history/       Saved requests, editor snapshots, and workspace storage
  images/        Extension icons
  manifest.json  Browser entry points and permissions
  options/       Settings page markup, styles, and form events
  requests/      Request building, cURL parsing, messaging, and HTTP execution
  responses/     Response formatting and saved panel height
  settings/      Response size settings and validation
  shared/        Storage areas, messages to the background, private window checks, and JSON colors
  sidebar/       Sidebar markup, styles, startup, and feature coordination
```

Feature modules do not import page modules from `sidebar/` or `options/`.
The cURL parser adapter in `src/requests/curl-parser.ts` passes the decompressed grammar bytes to `web-tree-sitter`.

## References

- [Extension.js](https://extension.js.org/): Extension development, browser targets, and production builds.
- [curlconverter](https://github.com/curlconverter/curlconverter): Parses cURL commands into request data. This project uses version 4.12.0.
- [web-tree-sitter 0.24.7](https://github.com/tree-sitter/tree-sitter/tree/v0.24.7/lib/binding_web): The WebAssembly runtime used by the Bash parser.
- [tough-cookie](https://github.com/salesforce/tough-cookie): Applies the browser rules for cookies. This project uses version 6.1.1.
- [Playwright extension testing](https://playwright.dev/docs/chrome-extensions): Loading extensions in Chromium for browser tests.
