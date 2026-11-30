# Release preparation

## Supernote Transcripts 0.18.0 prerelease

This document describes preparation and evidence for the 0.18.0 prerelease. Keep the package metadata (`manifest.json`, `package.json` and `package-lock.json`) on the same version. The release source commit and the version represented by the built artifact must be the same candidate.

### Source validation

On the exact candidate commit, use Node.js 22 and Python 3, then run:

```sh
npm ci
npm test
npm run check
npm run build
npm run package
```

`npm ci`, `npm test`, `npm run check`, and `npm run build` are the repository's CI install, test, type-check and build steps. Tests use fixtures and provider mocks; do not make paid recognition calls during CI or routine validation. Tests and packaging use Python 3's standard library; on Windows, `PYTHON` can select the interpreter executable. `npm run build` creates ignored root `main.js` from this tree.

### Manual-install ZIP

`npm run package` builds the runtime, creates and verifies the manual-install ZIP, and records SHA-256 hashes and release metadata under ignored `test-artifacts/releases/<version>/`. It requires a clean, committed tree and matching manifest/package/lockfile versions. The archive allowlist is runtime files (`main.js`, `manifest.json`, and `styles.css` when present), the project `LICENSE` and `NOTICE.md`, and `THIRD-PARTY-LICENSES/`. Verify the generated archive names and metadata against the exact candidate before attaching it. Include no source checkout, build inputs, local configuration, credentials, notebook data, `private/`, or `test-artifacts/` contents inside the ZIP. Do not force-add ignored private or test artifacts.

Record the exact source commit and the ZIP's SHA-256 in the release notes. Inspect the archive file list and checksum before attaching it to the matching prerelease. Do not claim a ZIP build, content inspection or checksum until each has actually been performed.

### Evidence and boundaries

- Report `npm test`, `npm run check`, `npm run build`, CI, package inspection, desktop behavior and physical-device acceptance as distinct evidence. A source build or passing CI does not establish installed desktop or device behavior.
- CI must not activate the plugin, modify a real vault, migrate user files, or change device state. Activation, staging, migration, cleanup, reload and recovery scripts are operator workflows; read their instructions and scripts before any local use.
- Live desktop or device checks require separate explicit operator authorization and must state whether evidence came from staged files or active code. Keep user data and credentials out of evidence.
- Publication is a separate step. Publish only when explicitly requested, and attach only the verified artifact for the matching candidate version and commit. A prerelease is not a community-plugin listing or device-acceptance claim.

## Optional components

MD Reader, Paper, Sidebar and Supernote Bridge are independent components with their own versions, packages, licenses and release evidence. Transcripts remains usable without them. If a coordinated bundle is prepared, pin each component's version, source commit, artifact hashes and license separately, and verify the bundle offline with no installation or user-data side effects. See [INTEGRATION.md](INTEGRATION.md) and the Bridge [build guide](scripts/subscription-nomad/android/README.md) for their separate contracts and procedures.
