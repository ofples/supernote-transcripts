# Markdown prompts and diagrams

Markdown prompt files and diagram workflows are available in the 0.18.0 prerelease.

## Markdown prompt notes

The prompt library uses ordinary Markdown files. Its default folder is `_supernote/Prompts/`; Recognition settings can point it to another vault folder. Support-file visibility preferences can keep the default folder out of File Explorer, Search, and Quick Switcher results.

The library lists Markdown notes in its configured folder. Run and source pickers can select any `.md` note in the vault, even when it has no prompt metadata. For a note without a category, the chooser supplies the intended category. Library-created notes include YAML frontmatter like this:

```yaml
---
supernote_prompt: 1
kind: recognition
id: 8d28f19a-6fbb-4cc6-a894-4abc6221bd59
---
Keep the writer’s wording and preserve meaningful structure.
```

`kind` may be `recognition`, `cleanup`, `diagram`, or `digest`. The library creates and maintains the note ID. External notes do not need frontmatter; the Markdown body is the prompt text. The body is read as authored, without trimming or reformatting. Digest prompts are global defaults used by manual and scheduled transcript summaries; they do not change recognition, cleanup, or diagram prompts. Creating a Digest prompt from the library starts from a source-grounded template that preserves supplied links and uncertainty and forbids adding facts.

### Which prompt applies

For recognition and cleanup, the most specific available note wins: a one-time run choice, then the source’s saved choice, then the global default. If a global file default is selected and you want a source to use the recognition instructions embedded in its profile, select a source-specific Markdown recognition prompt; otherwise the global file default takes precedence. If no file choice applies, existing profile or inline instructions continue to apply. Diagram refinement uses the global diagram note selected by `promptFiles.diagram`, then the built-in instructions; only configure a source-specific diagram note when you want that source to override the global choice. Manual and scheduled Daily Digest summaries use the selected Digest prompt (`promptFiles.digest`) or the built-in source-grounded instructions. A manual run can choose a one-time Digest prompt. The app supplies the source links and keeps them attached to the relevant entries; a prompt controls summary wording, not link destinations.

When work starts, the plugin saves an immutable text-and-hash snapshot with the run. Editing or moving the note does not change an in-progress request or its retry: retries use the original snapshot. Once a recognition run is complete, its active snapshot is released; a later new run reads the current Markdown. Recognition and cleanup provenance records the selected note path and text hash. Snapshot files are retained separately from the editable note.

Global prompt choices, including the Digest prompt, and source prompt choices are portable settings. Their Markdown files travel through vault sync as ordinary notes. Image API keys and device-specific source locations are not part of those bindings. Manual and scheduled digests use the same saved workflow settings on a device. Schedule settings, schedule state, and run log remain device-local. The Obsidian app must be open for scheduled work; Sync does not provide exactly-once execution across devices.

Digest run history exposes a summary of each run and does not copy the full transcript input or generated digest into status updates. Full-text input snapshots are stored as Markdown under `_supernote/Digest Inputs/` and may sync as vault data according to your vault exclusions. The alternating checked job files `digests-a.json` and `digests-b.json` hold device-local recovery state; do not copy them between devices. The full-text journal has no automatic deletion yet. It only covers dates for which snapshots have been recorded, subject to configured source, date-range, and input limits. Older history may have incomplete source coverage. The separate legacy no-AI excerpt checkpoints retain their existing 30-publication-day limit.

Transcript refresh uses a dedicated awaited, download-only companion hook for Cloud or Wi-Fi. If the installed Cloud Sync does not provide that hook, those refresh options are unavailable. General sync is not a safe substitute because it can upload or delete paired files. Local refresh remains available in the current app; alternatively sync separately, then use saved transcripts. Existing automatic/batch source policy and cost limits still apply to digest collection, and run history reports coverage warnings.

### Moving the prompt folder

The configured prompt folder is a vault folder. Moving the library requires a new or empty destination; existing destination contents are protected. On a successful move, global and source prompt references are updated with the files. If saving the settings fails, the move and references are rolled back. A storage-folder relocation also remaps current prompt-folder and note references that are inside the moved support tree; immutable run snapshots and previously agreed sync baselines keep their original paths.

### Existing revision history

Older settings may contain revision-based prompt histories. The library retains that history and imports each revision as its own Markdown note the first time the library is opened. Existing global defaults are mapped to the exact note for their selected revision, so text does not change during migration. The imported notes are editable Markdown from then on; later edits do not erase the original settings history.

## Diagram handling

Diagram handling is off by default. In Recognition settings, choose **Extract** to recognize diagram regions and save their original image crops, or **Generate** to also offer image refinement. The setting applies to new and explicitly re-recognized pages. Turning it on does not re-run cached pages automatically.

When diagram handling is enabled for a PDF, selectable text no longer takes the AI-free text extraction path for new pages. The provider must see the rendered page image to identify diagram regions. This can send a recognition request and has the usual recognition cost and privacy implications.

Extracted original crops are saved as vault image attachments. The transcript links to those originals, and text outside the marked diagram locations remains in place. If locations are malformed or an attachment cannot be saved, the issue is reported while the rest of the page text is retained. The original recognized page data remains the base record.

### Optional image refinement

Image refinement uses a separate image API key stored on the device. The image endpoint, model, and daily image-request limit are configured separately from recognition. Token and USD limits for text recognition do not price or cap image generation; review the image provider’s billing terms and use the daily request limit to bound requests.

The plugin saves the original crop and transcript before dispatching an image request. In Diagram evidence, you can compare the original and generated versions, select which one appears in the transcript, and adjust the crop. Crop adjustment is local and does not make an image-provider request. These choices change presentation only: original recognition text and page results remain unchanged.

An image request may have reached the provider even when the client does not receive a result. Such failures remain visible in diagram status and are not retried automatically. Use the explicit retry action only after reviewing the status; a repeated request could incur another image charge.

Waiting for a missing image connection or the daily image limit sends no request. After adding the key or changing/resetting the limit, **Update** can continue those waiting diagrams automatically.

Immutable image-job records are synchronized as Markdown when vault file listing is available. An interrupted attempt requires explicit retry; damaged or competing shared histories block requests pending review. Obsidian Sync is best-effort delivery and does not provide exactly-once image requests. A job record that has not arrived on another device cannot protect that device from starting the same work.

Generated and original image links are rebased when the transcript destination changes, a cleaned copy is written to a different folder, or a transcript is archived. History restore points also preserve diagram presentation overrides. These operations do not alter the raw recognition result.

## Implementation boundaries

- `PromptFiles` resolves Markdown bodies, validates managed metadata, migrates legacy revisions, and hashes exact prompt text through an injected file interface.
- `VaultPromptLibrary` adapts those operations to Obsidian, including note creation, file renames, defaults, and library relocation.
- `createDiagramWorkflow` accepts page images and detected regions independently of the document format or UI. It saves verified crops, accounts for image attempts, and resumes verified results.
- `DiagramImageProvider` is the provider interface. The OpenAI image-edit adapter handles multipart requests without writing its API key to the vault.
- `SharedDiagramJobs` writes immutable, checked job records and rejects conflicting received histories. Provider dispatch follows durable local and shared intent.
- The existing runtime still owns admission, source freshness checks, leases, pausing, publishing, and history. Settings and commands call that shared machinery.

Page recognition retains its original text, crops, fingerprints, and prompt provenance. Diagram choices are stored in `diagramOverrides` and the existing presentation overlay; publication receipts and restore points carry those choices. Additional document readers can supply rendered pages through `OpenNotebook`, and another UI can use the controller operations without implementing recognition or recovery again.
