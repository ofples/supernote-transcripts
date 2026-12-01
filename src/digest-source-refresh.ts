export interface DigestRefreshBridge {
  isSyncRunning?: boolean;
  syncBlockingReason?: string | null;
  lastSyncOutcome?: string;
  /** Installed Cloud Sync versions expose an awaited, boolean result. */
  syncMirroredNotebooks?(runAutomations?: boolean): Promise<boolean>;
  /** Optional stable adapter hook for hosts with an unattended Wi-Fi transport. */
  refreshForTranscripts?(transport: "cloud" | "wifi"): Promise<{complete: boolean; warnings?: string[]}>;
}
export function digestRefreshOptions(bridge?: DigestRefreshBridge) {
  return [
    {value:"none" as const,label:"Use saved transcripts",available:true},
    {value:"local" as const,label:"Update local notes first",available:true},
    {value:"cloud" as const,label:"Refresh from Supernote Cloud, then update",available:typeof bridge?.refreshForTranscripts==="function",
      ...(typeof bridge?.refreshForTranscripts!=="function"?{reason:"This Cloud Sync version has no download-only source refresh API. Refresh notes separately, then use local notes."}:{})},
    {value:"wifi" as const,label:"Sync over Wi-Fi, then update",available:typeof bridge?.refreshForTranscripts==="function",
      ...(typeof bridge?.refreshForTranscripts!=="function"?{reason:"This Cloud Sync version requires interactive Wi-Fi connection. Refresh notes separately, then use local notes."}:{})},
  ];
}
export async function refreshDigestSources(transport: "cloud"|"wifi", bridge?: DigestRefreshBridge): Promise<string[]> {
  if (!bridge) throw Error("Enable Supernote Cloud Sync before using this refresh option.");
  if (bridge.isSyncRunning) throw Error("A source sync is already running. Wait for it to finish, then retry the digest.");
  if (typeof bridge.refreshForTranscripts==="function") {
    const result = await bridge.refreshForTranscripts(transport);
    if(result?.warnings!==undefined&&(!Array.isArray(result.warnings)||result.warnings.length>100||result.warnings.some(warning=>typeof warning!=="string"||warning.length>1000)))
      throw Error("The source refresh returned invalid issue details. Review its activity before retrying.");
    if (result?.complete!==true) {
      const details=result?.warnings?.slice(0,3).join(" ").slice(0,650);
      throw Error(`Source refresh did not complete. The digest was not generated from stale notes.${details?` ${details}`:" Review Cloud Sync activity before retrying."}`);
    }
    return result.warnings ?? [];
  }
  if (transport === "wifi") throw Error("Unattended Wi-Fi refresh is unavailable in this Cloud Sync version. Choose local notes or update Cloud Sync.");
  // Full Cloud Sync can reconcile a paired folder (uploads/deletions) and run
  // independent automations. It is intentionally not a refresh fallback.
  throw Error("This Cloud Sync version has no download-only source refresh hook. Update it or refresh notes separately, then use local notes.");
}
