# Digest source refresh

The companion implementation is in Cloud Sync commit `252c163` on `codex/transcripts-refresh`, based on `1.0.5-wifi.11`. Check for the live method because the local build retains the base version number. It checks selected Mirror folders, uses the saved Wi-Fi address for notebooks, and stops on incomplete inventories or conflicts. The older patch below is historical and should not be applied over that implementation.

The Digests workflow can refresh configured notebook mirrors before updating
transcripts. This requires a narrow companion API on Supernote Cloud Sync:

```ts
refreshForTranscripts(transport: "cloud" | "wifi"): Promise<{
  complete: boolean;
  warnings?: string[];
}>;
```

The operation must finish its inventory and local downloads before resolving.
It must preserve local edits and existing mirror protections, reject concurrent
work, and report incomplete inventories or connection failures. Wi-Fi requires
a saved connection; unattended execution must never open a connection dialog.
Warnings describe nonfatal coverage limitations and contain no credentials.

This API must not reconcile the paired folder, upload or delete remote files,
or trigger separate watch-hook automations. The ordinary
`syncMirroredNotebooks(false)` method is not a substitute: it still performs
paired-folder reconciliation. Transcripts never calls that method as a source
refresh fallback.

Cloud and Wi-Fi choices are disabled when the companion has no compatible
hook. Local transcript updating and saved-transcript digests work independently
of the companion. A pause or app deactivation after an awaited refresh prevents
the next transcription request from starting.

## Companion candidate

The companion adapter candidate is developed separately from the installed
plugin, against Cloud Sync commit `2f5577011e849014578966d701c37b6a0375e1fc`.
`digest-refresh.patch` contains the companion source, documentation and offline
regression tests. In a clean checkout of that exact base, review it with
`git apply --check digest-refresh.patch`, then apply it with `git apply`.
Follow the companion's pinned pnpm build and validation instructions. Applying
or building it does not install it, publish a release, or alter an existing
vault configuration.

The candidate uses exclusive creation for newly downloaded files. Existing
notebooks whose upstream bytes changed require an ordinary sync first: the
public Obsidian API has no atomic conditional replacement for binary files.
The unattended hook preserves those files, reports incomplete coverage and
stops the digest. It does not silently continue with old transcript inputs.
This conservative adapter is therefore not a replacement for ordinary sync.
Cloud Sync `1.0.5-wifi.8` as published does not contain this hook.
