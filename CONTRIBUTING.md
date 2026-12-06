# Contributing

Supernote Transcripts is an Obsidian plugin that reads notebook and document sources and publishes managed Markdown. Contributions should preserve the plugin's existing data, settings, callback, adapter and page-link contracts.

## Development setup

- Use Node.js 22 and npm. Install the checked-in dependency tree with `npm ci`.
- Run `npm test`, `npm run check`, and `npm run build` for relevant production changes. These are also the steps used by `.github/workflows/ci.yml`.
- Tests and release packaging use Python 3's standard library; make Python 3 available in the development environment (`PYTHON` may select its executable when packaging).
- `npm run package` builds and verifies the manual-install ZIP. It requires a clean, committed tree with matching package versions, and writes ZIPs, hashes and metadata under ignored `test-artifacts/releases/<version>/`.
- `npm run build` generates the root `main.js`. It is ignored build output; do not commit it as source.
- Keep `package-lock.json` in sync with intentional dependency changes. Do not modify third-party clones or their dependencies as a shortcut.

## Architecture and compatibility

- Keep core behavior headless and dependency-injected where practical. Obsidian APIs belong at the plugin boundary and should be adapted into core interfaces, rather than required throughout core logic.
- Treat original `.note` and other selected source files as immutable, read-only input. Write generated transcripts and plugin state through their established destinations and adapters; do not edit source files as part of parsing, recognition, recovery or migration.
- Preserve durable state and compatibility: existing configuration, page identities and fingerprints, cached results, managed output, publication history, issue history, ledgers and drafts must not be silently discarded or regenerated. Additive or versioned migrations should be restart-safe and retain unrelated fields.
- Preserve shared-settings semantics. Portable settings may include source choices and vault-relative paths, but credentials, tokens, device-local source paths, local run state and accounting remain local. Never put credentials or secrets in shared files, logs, fixtures or screenshots.
- Preserve public callbacks and optional adapter contracts, including graceful fallback when an optional provider is missing or incompatible. Document any intentional contract change.
- Keep the trusted extension boundary in the standalone public contract (`src/extension-api.ts`): extensions provide read-only input, page-scoped processing or copy-producing source processing; the host retains provider credentials, budgets, queueing and publication. See the [extension developer guide](docs/extensions.md) before changing this API.
- Prefer declarative `ui.settings` fields and contextual `ui.actions` so features share the normal controls, source inheritance and Save/Cancel transaction. A custom Settings view must update the host draft, honor its abort signal and dispose its resources; it must not persist edits independently.
- Verify extension UI changes with the [offline acceptance flow](docs/extension-ui-acceptance.md), including narrow layouts, removed providers and failed saves. Report synthetic screenshots separately from installed Obsidian or device evidence.

## Tests and pull requests

- Keep tests offline. Use fixtures, fake Obsidian boundaries and provider mocks for parsing, request-shape, UI and failure behavior. Tests and validation must not make paid recognition calls by default.
- Add focused tests for changed behavior, including preservation and failure cases where relevant. For UI changes, include screenshots when they materially clarify the change; use synthetic data with no personal notebook content.
- Keep pull requests scoped. Explain the user-visible behavior, compatibility or migration impact, and the checks run. Link related issues where appropriate.
- Report bugs with the plugin version, Obsidian/device context, reproducible steps and redacted diagnostics. Remove API keys, tokens, authorization headers, callback query values, personal paths, notebook content and private identifiers before sharing logs or screenshots.

## Privacy and licensing

- Do not commit local configuration, credentials, signing keys, raw notes, private backups or private evidence. Root `.gitignore` excludes `private/` and `test-artifacts/`; never force-add their contents.
- The project is licensed under GPL-3.0-or-later. New contributions must be compatible with that license and retain applicable third-party notices and license texts.
