# Integrated extension UI

## Product behavior

Features appear where the work happens. The normal Settings screen contains their defaults; source settings contain overrides; notebook details and source actions contain relevant operations. These surfaces do not add extension badges, implementation identifiers or a parallel workspace. Registered file inputs continue to drive the existing Add source and Transcribe selectors.

The default contribution is declarative: labels, bounded field types, prompt-note selection, ordering and contextual actions. The host renders those controls using its existing spacing, typography and responsive layout. An optional custom Settings view is a deliberate escape hatch for richer interactions; the host still supplies its surrounding title, Save/Cancel and lifecycle.

## Contracts and boundaries

- `ExtensionManifest.ui.settings` contributes editable fields to Settings and source settings, where the host provides a Save/Cancel transaction. Field keys are local to the feature. Advanced fields use one disclosure. Per-source inheritance is explicit and reversible. Notebook details and source rows contribute actions rather than unsaved settings forms.
- `ui.actions` contributes buttons to source rows, source settings or notebook details. Availability is derived from current host state and checked again on click. Built-in intents open existing Cleanup/Diagrams workflows or the standard source-processor run form. Rendering a button or opening a form never starts recognition.
- `ui.settingsViews` contributes an optional Settings view. It receives an immutable configuration snapshot, a draft-update callback and an abort signal. The host disposes the view on navigation, refresh or close, including late asynchronous mounts and exceptions.
- Default forms share one draft and the surrounding Save/Cancel transaction. Validation happens before mutation. Stale configurations and replaced providers are rejected; failed saves retain drafts and roll back only owned changes.
- The registry owns stable registration identities. An old view or action cannot operate on a provider that was removed and replaced under the same id.
- Core operation services own provider credentials, requests, budgets, queueing, cancellation, recovery and publication. Extension callbacks run as trusted installed plugin code; this API is not a sandbox or a code loader.

## Built-in conversion

Input factories and their PDF lifetime move to `src/builtins/inputs.ts`. Diagram policy, compatibility recipe construction, record helpers and UI declarations belong to the Diagrams module. Cleanup owns prompt construction, response interpretation and its UI contribution; its managed replacement path continues through guarded host publication. Source Summary contributes its prompt and contextual action through the same mechanism as an external source processor.

Existing settings remain in their current locations. Narrow bindings project them into the generic form model and write back without changing cache identities, shared settings contracts or saved transcripts. Optional third-party settings remain device-local.

## Verification and completion

1. Exercise declarations, validation, inheritance, batch staging, stale drafts, removed providers, click-time availability and custom view cleanup with offline fixtures.
2. Run existing recognition, diagram, cleanup, prompt-library, digest and page-link regressions, then type checking and the production build.
3. Render synthetic global defaults, source overrides, notebook actions, source processor runs and custom views on desktop/light/dark and narrow/Nomad layouts. Test keyboard access, footer reachability, labels, overflow and disposal; make no provider requests.
4. Inspect the screenshots, correct observed layout problems, repeat the affected checks, and retain final screenshots with an evidence report.

This implementation pass prepares a local candidate. It does not install into Vedas, modify a real device or publish a release.
