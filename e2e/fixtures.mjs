/** Real extension installation, isolated disk profiles, and a local HTTP server for each test. */
import {test as base, chromium, expect} from '@playwright/test'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {TestHttpServer} from './http-server.mjs'
import {SidePanel} from './side-panel.mjs'

/** The folder that receives one `.webm` video for each browser page when `FACTORY_EVIDENCE=1` is set. */
const EVIDENCE_VIDEO_DIR = fileURLToPath(new URL('../.factory-evidence/videos', import.meta.url))

/**
 * Build the video recording option of the browser session.
 *
 * @returns A Playwright recording option when `FACTORY_EVIDENCE=1` is set.
 * Otherwise an empty object, so normal test runs record nothing.
 */
function evidenceVideoOptions() {
  if (process.env.FACTORY_EVIDENCE !== '1') return {}
  return {recordVideo: {dir: EVIDENCE_VIDEO_DIR, size: {width: 1100, height: 1000}}}
}

/** Launch and restart the built extension while retaining only this test's private browser profile. */
class ExtensionSession {
  context
  extensionId
  profile
  extensionPath = fileURLToPath(new URL('../dist/chromium', import.meta.url))

  /** Bind the temporary profile path. The fixture owns its deletion. */
  constructor(profile) {
    this.profile = profile
  }

  /** Load the actual manifest and background worker in Playwright's full Chromium browser. */
  async start() {
    this.context = await chromium.launchPersistentContext(this.profile, {
      channel: 'chromium',
      headless: true,
      viewport: {width: 1100, height: 1000},
      ...evidenceVideoOptions(),
      args: [
        `--disable-extensions-except=${this.extensionPath}`,
        `--load-extension=${this.extensionPath}`
      ]
    })
    let [worker] = this.context.serviceWorkers()
    if (!worker) worker = await this.context.waitForEvent('serviceworker')
    const workerUrl = new URL(worker.url())
    this.extensionId = workerUrl.hostname
  }

  /** Open the production sidebar document with real extension APIs, storage, ports, and permissions. */
  async openPanel() {
    const page = await this.context.newPage()
    await page.goto(`chrome-extension://${this.extensionId}/sidebar/index.html`)
    await page.waitForFunction(panelRestored)
    return page
  }

  /** Open the production options page and wait until it loads the saved settings. */
  async openOptions() {
    const page = await this.context.newPage()
    await page.goto(`chrome-extension://${this.extensionId}/options/index.html`)
    await page.waitForFunction(optionsLoaded)
    return page
  }

  /** Allow the extension in private windows through the browser's own settings page. The change needs a restart. */
  async allowPrivateWindows() {
    const page = await this.context.newPage()
    await page.goto(`chrome://extensions/?id=${this.extensionId}`)
    await page.evaluate(allowPrivateAccess, this.extensionId)
    await this.restart()
  }

  /** Open a new private window and return its ID. */
  async openPrivateWindow() {
    const page = await this.openPanel()
    const windowId = await page.evaluate(createPrivateWindow)
    await page.close()
    return windowId
  }

  /** Open the real side panel of a window. Extension pages cannot open as tabs in a private window. */
  async openSidePanel(windowId) {
    const page = await this.openPanel()
    const session = await this.context.browser().newBrowserCDPSession()
    /** Return the IDs of the open sidebar documents, including the ones in tabs. */
    const sidebarIds = async () => {
      const {targetInfos} = await session.send('Target.getTargets')
      return targetInfos.filter(({url}) => url === page.url()).map(({targetId}) => targetId)
    }
    const before = await sidebarIds()
    await page.evaluate(openWindowPanel, windowId)
    let openedId
    await expect.poll(async () => {
      openedId = (await sidebarIds()).find((id) => !before.includes(id))
      return openedId
    }).toBeTruthy()
    const panel = new SidePanel(session, openedId)
    await panel.connect()
    await page.close()
    return panel
  }

  /** Close a window through the browser. */
  async closeWindow(windowId) {
    const page = await this.openPanel()
    await page.evaluate(removeWindow, windowId)
    await page.close()
  }

  /** End the browser process and relaunch the same profile to verify on-disk persistence. */
  async restart() {
    await this.context.close()
    this.context = undefined
    await this.start()
  }

  /** Close the current browser, including any panels and real worker processes. */
  async close() {
    await this.context?.close()
    this.context = undefined
  }
}

/** Check that the production sidebar ran its scripts and restored its fields. */
function panelRestored() {
  const root = document.querySelector('#root')
  return document.readyState === 'complete' && root && !root.inert
}

/** Check that the options page loaded the saved settings and enabled its form. */
function optionsLoaded() {
  const form = document.querySelector('#settings-form')
  return form && !form.inert
}

/** Browser callback: turn on the "Allow in Incognito" switch of one extension. */
function allowPrivateAccess(extensionId) {
  return new Promise((resolve) => {
    chrome.developerPrivate.updateExtensionConfiguration({extensionId, incognitoAccess: true}, resolve)
  })
}

/** Browser callback: open a private window and return its ID. */
async function createPrivateWindow() {
  const {id} = await chrome.windows.create({incognito: true, url: 'about:blank'})
  return id
}

/** Browser callback: open the side panel. Playwright runs it as a user action, which the browser requires. */
function openWindowPanel(windowId) {
  return chrome.sidePanel.open({windowId})
}

/** Browser callback: close one window. */
function removeWindow(windowId) {
  return chrome.windows.remove(windowId)
}

/** Create a unique profile and always close its browser before removing its files. */
async function extensionFixture({}, use) {
  const prefix = join(tmpdir(), 'browsercurl-e2e-')
  const profile = await mkdtemp(prefix)
  const extension = new ExtensionSession(profile)
  try {
    await extension.start()
    await use(extension)
  } finally {
    await extension.close()
    await rm(profile, {recursive: true, force: true})
  }
}

/** Start and stop the real HTTP service, including pending sockets, for each requesting test. */
async function serverFixture({}, use) {
  const api = new TestHttpServer()
  try {
    await api.start()
    await use(api)
  } finally {
    await api.close()
  }
}

/** Use extension for an isolated browser and disk profile. Use api for a loopback HTTP service owned by the test. */
export const test = base.extend({extension: extensionFixture, api: serverFixture})

/** Use Playwright's assertions for automatic browser waits and readable failure reports. */
export {expect} from '@playwright/test'
