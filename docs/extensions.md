# Extension API (version 1)

Supernote Transcripts exposes a trusted, in-process extension API for other Obsidian plugins. It currently has three extension kinds: file input readers, per-page processors, and whole-source processors. This is an API for plugins installed by the user; Transcripts does not load code from files, download extensions, or sandbox them. An extension runs with the privileges of its own Obsidian plugin.

The host owns provider credentials, model/provider selection, recognition budgets, queueing, validation of provider responses, and publication of managed transcripts. Extensions may contribute input readers, focused instructions, or pure Markdown transformations. They do not receive a credential or a generic write API. A source processor declares `output: "copy"`; its result is a separate Markdown copy so the original transcript remains intact.

## Find the API

An external Obsidian plugin can inspect the loaded Transcripts plugin after its own `onload`:

```ts
const host = this.app.plugins.plugins["nomad-transcripts"] as {
  extensions?: TranscriptsExtensionsV1;
} | undefined;
const api = host?.extensions;
if (!api || api.apiVersion !== 1) {
  // Keep this integration unavailable and explain how to enable/update Transcripts.
  return;
}
```

The public contract is the standalone `src/extension-api.ts`; it has no Obsidian, Node, or internal runtime dependencies. Reader types such as `ReadOnlySource`, `OpenNotebook`, and `PageDescriptor` are exported from this public file too. Check both API presence and `apiVersion`; do not assume a compatible property name means a compatible API. There is no guaranteed Obsidian event for another plugin becoming enabled later. Resolve on load and when the user next opens your integration, and provide a retry/re-enable action. If Transcripts is disabled or unloaded, treat the integration as unavailable. Register only after finding the API.

The `ui` host property is optional. Contributions declared on an extension manifest are host-rendered when present; code that directly calls `api.ui` must separately check it before use. If UI support is unavailable, keep your processing extension usable through its public processing API or explain that the UI integration needs a newer compatible host.

Registration returns a disposer. Keep it and call it when your plugin unloads; also dispose before re-registering after a retry. This lets Transcripts remove the extension cleanly. Do not rely on undocumented workspace events or on an integration surviving a Transcripts reload.

```ts
private disposeTranscriptsExtension?: () => void;

private connectTranscripts(): boolean {
  this.disposeTranscriptsExtension?.();
  this.disposeTranscriptsExtension = undefined;
  const host = this.app.plugins.plugins["nomad-transcripts"] as
    { extensions?: TranscriptsExtensionsV1 } | undefined;
  const api = host?.extensions;
  if (!api || api.apiVersion !== 1) return false;
  this.disposeTranscriptsExtension = api.register(myExtension);
  return true;
}

onunload() {
  this.disposeTranscriptsExtension?.();
  this.disposeTranscriptsExtension = undefined;
}
```

The opt-in [Math and equations processor](../src/builtins/equations.ts) uses only the public types. It builds independently and is registered alongside the other bundled features in [the catalog](../src/builtin-extensions.ts). The examples below use separate IDs.

Page processors with a settings placement and an enable control automatically appear in **Transcribe → Run options**. A one-run On or Off choice records the processor ID and version with the queued job. The host resolves the source configuration and prompt and applies the one-run enable choice last. Missing or changed processor versions block processing. The override never writes to the source defaults. A source stores only changed fields. Use **Use default settings** to remove all its overrides.

## Device-local configuration

Use `configure(id, { enabled, settings, promptFile }, source?)` to save a user's choices. These values are device-local. For a source-specific override, `source` must exactly match the configured rule's original `rule.source` path; if that rule points to a folder, its override applies to files contained by that folder. Omit `source` for the extension-wide default. `configuration(id, source?)` reads the effective configuration. Keep settings JSON-compatible, define `defaults` in the manifest, and validate user settings in `validateSettings` with a clear error. Prompt files are for processors: the host resolves a selected prompt into an immutable Markdown body before passing it as `context.prompt`. Input readers do not use prompt files or source-specific overrides; their options are global to that extension. Extensions should not retain editor references or read another plugin's private settings.

Built-in extension configuration and existing user settings remain owned by Transcripts. An external extension should use its own stable, lowercase ID and must not reuse or overwrite a built-in ID. External page processors are opt-in unless they explicitly set `enabledByDefault: true`.

## File input reader

An input extension claims one or more lowercase filename suffixes. Compound suffixes such as `.transcript.txt` are supported. Overlapping claims such as `.txt` and `.foo.txt` are rejected; each supported suffix must have one unambiguous owner. `platforms` declares desktop and/or Nomad support. Set `content: "text"` when the source provides authoritative selectable text; the host can extract it without AI recognition. `preview: "none"` is appropriate for text-only inputs; callers must not assume image preview is available. The returned `ReadOnlySource` must enumerate only supported files, provide a revision token, open read-only content, and close resources. Keep page IDs stable across edits to the same logical pages, while changing each page fingerprint when its contents change. Transcripts salts external source revisions and page fingerprints with the extension ID, version, and settings, so a behavior, version, or setting change invalidates cached results. Do not write source files.

This minimal text-only outline shows the adapter boundary. `vaultTextSource` is extension-owned code implementing `ReadOnlySource` over the extension's chosen files; it must enforce the suffix and read-only behavior described above.

```ts
const textInput: FileInputExtension = {
  id: "acme-text-input",
  version: "1.0.0",
  name: "Plain text input",
  kind: "input",
  extensions: [".transcript.txt"],
  platforms: ["desktop"],
  preview: "none",
  content: "text",
  createReader(context) {
    context.reportProgress("ready", "Plain text reader is ready");
    return vaultTextSource; // A read-only implementation supplied by this plugin.
  },
};
```

The extension contract exports `ReadOnlySource`, `OpenNotebook`, `PageDescriptor`, and related reader types for implementing this adapter. `ReadOnlySource.open()` should support text using `OpenNotebook.readText()`; it need not fabricate an image preview. Keep revision/fingerprint generation deterministic and based on the content identity needed by your format, rather than timestamps alone where a stronger revision is available.

## Per-page processor: math instructions example

A page processor can supply page-scoped instructions before host dispatch and/or transform validated response text into Markdown. The hook applies to visual page recognition; it does not extract text when AI recognition is off. `prepare` may return revised instructions or an image. Its context contains the source path, format, immutable page descriptor, image, effective settings, optional resolved prompt body, and abort signal. `process` receives a `variant` of `"recognized"` or `"reconciled"` and can transform either recognized text or the reconciled result. It is a deterministic Markdown transformation, not a provider call or publication hook. The host validates the provider response envelope before this hook and does not let an extension replace the host's JSON response schema. When diagram processing is enabled, replacing the page image with a geometry-changing image is rejected before provider dispatch.

```ts
const mathPageProcessor: PageProcessorExtension = {
  id: "acme-math-reading",
  version: "1.0.0",
  name: "Math reading instructions",
  kind: "page",
  enabledByDefault: false,
  defaults: { preserveNotation: true },
  validateSettings(settings) {
    if (settings.preserveNotation !== undefined && typeof settings.preserveNotation !== "boolean") {
      throw new Error("preserveNotation must be true or false.");
    }
  },
  async prepare(context) {
    if (context.signal.aborted) throw new Error("Processing cancelled.");
    return {
      instructions: [
        "Interpret handwritten mathematical notation on this page.",
        "Preserve symbols, variable names, subscripts, superscripts, and line order.",
        "Use readable Markdown and LaTeX delimiters for equations.",
        "Mark genuinely uncertain symbols explicitly; do not silently invent steps.",
      ].join("\n"),
    };
  },
  process({ text }) {
    return text.trim();
  },
};
```

This example is intentionally shorter than the bundled processor. Do not place secrets or provider-specific API calls in `prepare` or `process`.

A drawing detector may declare `responseFeatures: ["diagram-regions"]`. The host then adds its existing region response protocol, validates the returned bounds and placement tokens, and saves original crops through the shared attachment lifecycle. The detector supplies its interpretation instructions; it does not write attachments or invent a competing provider response schema. Built-in Diagrams uses this same capability. A processor that replaces page images cannot be combined with region cropping in version 1, because later crop adjustment must use the original page geometry.

## Whole-source processor: summary copy

A source processor receives the current Markdown and page descriptors, prepares one instruction string, and may transform the host's validated Markdown response. The host runs it through its own provider, model, budget, cancellation, and queue path. `processSource` is the explicit API to run it; the optional `copyPath`, `model`, `settings`, and `promptFile` are run options, not authority to overwrite the original. A processor uses its own selected prompt file and settings; it does not inherit the built-in cleanup workflow's prompt. By default, the result is a separate copy. Do not implement direct vault writes in the processor. The built-in cleanup workflow remains a separate guarded in-place operation exposed through `cleanupDocument`; an extension's `processSource` output remains copy-safe and does not invoke or replace that cleanup API.

```ts
const sourceSummary: SourceProcessorExtension = {
  id: "acme-source-summary",
  version: "1.0.0",
  name: "Source summary",
  kind: "source",
  output: "copy",
  defaults: { length: "short" },
  validateSettings(settings) {
    if (settings.length !== undefined && !["short", "detailed"].includes(String(settings.length))) {
      throw new Error("length must be short or detailed.");
    }
  },
  prepare(context) {
    const length = context.settings.length === "detailed" ? "detailed" : "short";
    return [
      `Create a ${length} summary of this Markdown source.`,
      "Preserve its factual meaning and distinguish explicit statements from uncertainty.",
      `Source format: ${context.format}. Page count: ${context.pages.length}.`,
    ].join("\n");
  },
  process({ text }) {
    return text.trim() + "\n";
  },
};

const disposeSummary = api.register(sourceSummary);
await api.configure("acme-source-summary", {
  enabled: true,
  settings: { length: "short" },
});
await api.processSource("acme-source-summary", sourcePath);
```

Provide a suitable separate destination through `copyPath` only when the user chooses one. Do not interpret `processSource` completion as permission to replace a managed transcript. Keep `process` pure: it should return Markdown and leave path selection and publication to the host.

## Queue a source processor

The built-in run form automatically queues a registered source processor when another operation is active. A separate plugin command can submit the same work directly from a user action. Check for the optional method because older API v1 hosts lack it.

```ts
if (api.enqueueSource) {
  const jobId = api.enqueueSource("acme-source-summary", sourcePath, {
    copyPath: "Reviews/Weekly summary.md",
  });
  // Admission succeeded. Follow the job in Transcripts → Queue.
} else {
  await api.processSource("acme-source-summary", sourcePath);
}
```

Pass the notebook source path, not its output Markdown path. The call returns a local job ID immediately and throws if admission fails. It starts when idle or waits behind the active batch. The host copies the options and rechecks the registered processor, source, provider, destination and spending limits before use. A disabled or replaced processor cannot silently take over the queued request. The operation writes a separate copy. Use `processSource` for an immediate request whose promise resolves on completion.

The queue is local to this device. Users can cancel pending work and inspect failures in Queue. Restarting Obsidian preserves a receipt and requires resubmission. Page processors such as equations run with each applicable recognition request. File readers supply the input. Neither is a standalone source job.

## Host-rendered settings and actions

An extension can contribute validated settings fields, a Markdown prompt selector, contextual actions, and an optional custom Settings view. Declare placement explicitly: `settings` is global, `source-settings` is an override on one configured source, `details` is a notebook action area, and `source-row` is the source list. Source settings can inherit global defaults or store local values. The host renders fields and includes their edits in the existing Save/Cancel transaction; extensions do not persist UI edits themselves.

Use the typed field schema (`boolean`, `text`, `textarea`, `number`, or `select`) for ordinary options. Set `placements` on a field when its values should only appear in some of the contribution's placements. Prompt selectors refer to the host's saved prompt notes and preserve the normal prompt inheritance rules. Validate any cross-field or domain-specific constraints in `validateSettings` as well.

Actions declare placements and optional requirements (`file`, `transcript`, `complete`, `idle`, `ai`). The host recalculates availability when invoked and passes a read-only context with source identity, transcript completeness, busy/AI state, and an abort signal. An action may provide a synchronous or asynchronous `run` handler, or a host intent such as `open-cleanup`, `open-diagrams`, or `open-source-processor`. Displaying an action never starts a paid request. Keep handlers short, honor cancellation, and avoid performing persistence outside the host's existing workflows.

Custom settings views receive a frozen configuration snapshot, an `AbortSignal`, and `update(configuration)` for staging a draft. The surrounding host Save/Cancel controls own persistence. Return a cleanup callback for listeners or resources created by `render`; the host aborts and cleans up the view when it closes or is replaced. Do not retain host elements or continue asynchronous work after abort.

This source processor contributes a select, toggle, prompt selector, custom Settings tab, and a details action that opens the host's copy workflow:

```ts
const notation: SourceProcessorExtension = {
  id: "acme-notation", version: "1.0.0", name: "Notation helper",
  kind: "source", output: "copy",
  defaults: { notation: "unicode", includeSteps: false },
  prepare: ({ settings }) => `Render notation as ${settings.notation}.`,
  ui: {
    settings: {
      placements: ["settings", "source-settings"],
      title: "Notation helper",
      prompt: { label: "Notation prompt", scope: "recognition" },
      fields: [
        { key: "notation", label: "Notation style", type: "select", options: [
          { value: "unicode", label: "Unicode" }, { value: "latex", label: "LaTeX" },
        ] },
        { key: "includeSteps", label: "Include derivation steps", type: "boolean" },
      ],
    },
    settingsViews: [{
      id: "reference", title: "Notation reference",
      render(container, { configuration, signal, update }) {
        const input = container.createEl("input", { type: "text" });
        input.value = String(configuration.settings?.reference ?? "");
        input.addEventListener("input", () => update({
          ...configuration,
          settings: { ...configuration.settings, reference: input.value },
        }), { signal });
        return () => input.remove();
      },
    }],
    actions: [{
      id: "generate", label: "Generate notation copy", placements: ["details"],
      requires: ["file", "transcript", "complete", "idle", "ai"],
      intent: "open-source-processor",
    }],
  },
};

const dispose = api.register(notation);
this.register(() => dispose());
```

Settings fields and custom-view updates are staged in Transcripts' existing settings transaction. The extension should not write those values itself. The source action opens a host form; it does not run until the user chooses **Generate copy**.

The synthetic browser acceptance flow and its limitations are documented in [Extension UI acceptance](extension-ui-acceptance.md).

## Compatibility and failure handling

- Check API presence and exact supported major version before registration. Keep your own feature usable when Transcripts is absent or incompatible.
- Handle registration or configuration errors as user-visible integration errors. Do not silently fall back to writing files yourself.
- Use a unique stable ID; increment `version` when behavior changes materially.
- Treat `AbortSignal` as cancellation and do not continue expensive work after it is aborted.
- Do not assume an extension is enabled just because it registered. Respect effective device-local configuration and opt-in defaults.
- Keep extensions trusted and narrowly scoped. There is no code loader, sandbox, generic filesystem-write permission, or extension marketplace in this API.
