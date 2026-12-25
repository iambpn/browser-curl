# Install release packages

Use these packages for Chrome or Firefox development and testing. For normal use, install from the [Chrome Web Store](../README.md#install-from-the-chrome-web-store) or [Firefox Add-ons](../README.md#install-from-firefox-add-ons).
Download the package for your browser from [GitHub Releases](https://github.com/iambpn/browser-curl/releases).
ZIP files contain unpacked builds. Firefox `-unsigned.xpi` files have no Mozilla signature. Chrome `-self-signed.crx` files use a local signing key.

## Chrome

### Install the ZIP

1. Extract the Chromium ZIP into a folder you can keep on your computer.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode**.
4. Select **Load unpacked**.
5. Select the extracted folder that contains `manifest.json`.
6. Open Chrome's extensions menu and pin **browsercurl** for easy access.

Keep the extracted folder after installation. Select the browsercurl toolbar icon to open the sidebar.
See [Chrome's installation guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) for more details.

### Install the CRX

On Linux, Chrome permits manual installation of locally signed CRX packages:

1. Download the `-chromium-self-signed.crx` file.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Drag the CRX file onto that page.
4. Review the permissions and confirm the installation if Chrome allows it.

Standard Chrome on Windows and macOS restricts installation outside the Chrome Web Store to enterprise-managed environments.
Use the [Chrome Web Store version](https://chromewebstore.google.com/detail/epkhipffedmlolhnklnmmhbdmbljbnng) on those platforms, or the ZIP instructions above for local development.
A self-signed CRX is not Chrome Web Store signed. See [Chrome's distribution rules](https://developer.chrome.com/docs/extensions/how-to/distribute).

## Firefox

### Temporary installation

Standard Firefox Release blocks normal installation of unsigned XPI files. Load the unsigned XPI or ZIP temporarily for testing:

1. Open `about:debugging` in Firefox.
2. Select **This Firefox**.
3. Select **Load Temporary Add-on**.
4. Select the downloaded `-firefox-unsigned.xpi` or Firefox ZIP. You can also extract the ZIP and select its `manifest.json` file.
5. Select the browsercurl toolbar icon to open the sidebar.

Firefox removes the temporary installation when you restart the browser. Repeat these steps to load it again.
See [Firefox's temporary installation guide](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) for more details.

### Persistent installation for development

Firefox Developer Edition, Nightly, and ESR support unsigned installation when signature checks are disabled.
This approach does not work in standard Firefox Release or Beta.

For guidance, see [Installing unsigned extensions permanently to Firefox Developer edition](https://wiringbits.net/browser-extensions/2020/11/27/installing-unsigned-extensions-permanently-to-firefox.html/).
The article includes an update explaining the Firefox Release limitation.
Check [Mozilla's Firefox edition guide](https://extensionworkshop.com/documentation/develop/choosing-a-firefox-version-for-extension-development/) for supported development versions.

In a separate development profile on a supported Firefox edition:

1. Open `about:config`.
2. Set `xpinstall.signatures.required` to `false`.
3. Open `about:addons` and select **Install Add-on From File** from the gear menu.
4. Select the `-firefox-unsigned.xpi` file and confirm the installation.

Disabling signature checks affects every extension in that profile. Re-enabling checks can disable unsigned extensions.
For normal Firefox Release installation, use the [Firefox Add-ons version](https://addons.mozilla.org/en-US/firefox/addon/browsercurl/). See [Mozilla's signing guide](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/).
