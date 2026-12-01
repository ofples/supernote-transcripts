# Digest source refresh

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

The companion adapter candidate is developed separately from the installed
plugin, against Cloud Sync commit `2f5577011e849014578966d701c37b6a0375e1fc`.
Its source patch belongs alongside this document. Applying or building it does
not install it, publish a release, or alter an existing vault configuration.
