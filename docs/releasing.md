# Releasing

Create installable packages and publish a release. For setup and builds, see [Development](development.md).

## Release workflow

Use the repository's [release-browsercurl skill](../.agents/skills/release-browsercurl/SKILL.md) to prepare and publish a release.
Invoke it as `$release-browsercurl` and provide a version, or let it select the next unused patch version.
The workflow cleans generated files, rebuilds both browsers, runs tests, and prepares ZIP, unsigned XPI, self-signed CRX, and checksum files.
It also checks source provenance, preserves the Chrome signing key, and verifies the uploaded release assets.

## Create unsigned XPI and self-signed CRX packages

The packaging script uses existing files. It does not rebuild the application or upload release assets.

By default, it reads `dist/releases/browsercurl-<version>-firefox.zip` and the build in `dist/chromium/`.
The version comes from `package.json` for the default ZIP path and from the Chromium manifest for the CRX filename.
Create the Firefox ZIP first. Run `pnpm build` if you need a fresh Chromium build.

```bash
pnpm package:firefox      # Convert the existing Firefox ZIP to an unsigned XPI
pnpm package:chrome       # Package the existing Chromium build as a self-signed CRX
pnpm package:extensions   # Create both packages
```

To choose an existing ZIP or a different Chromium build directory, pass its path:

```bash
pnpm package:firefox /path/to/firefox.zip
pnpm package:chrome /path/to/chromium-build
```

Packages are written to `dist/releases/`. The XPI name appends `-unsigned.xpi` to the ZIP's base name without changing its contents.
The CRX is named `browsercurl-<version>-chromium-self-signed.crx`. A valid CRX requires a cryptographic signature, even for local distribution.

Chrome or Chromium must be installed for CRX packaging. The script uses the `google-chrome` executable by default.
Set `CHROME_BINARY` when your executable has another name or path:

```bash
CHROME_BINARY=/usr/bin/chromium pnpm package:chrome
```

The first Chrome packaging attempt creates `.keys/chromium.pem` if no key exists. Later attempts reuse it to preserve the extension ID.
This directory is ignored by Git. Keep a private backup of the key and never include it in release uploads.
Set `CRX_KEY_PATH` to use another key location. The script creates a key there if it does not exist.
Store custom keys outside build, release, and cleanup folders. The script rejects keys inside build or release folders, including through symbolic links.

```bash
CRX_KEY_PATH=/private/path/chromium.pem pnpm package:chrome
```

The script validates the Firefox ZIP and rejects archives with signing metadata or a nested manifest.
Each completed package replaces an earlier file with the same name. A failure while creating a package preserves its earlier file.
Use files from the release's tagged commit when preparing assets for an existing release.
