import type { AutomaticCheckMode, NotebookCheckOptions, SourceSelection, PageDescriptor, NotebookDescriptor, OpenNotebook, ReadOnlySource } from "./extension-api";
export type { AutomaticCheckMode, NotebookCheckOptions, SourceSelection, PageDescriptor, NotebookDescriptor, OpenNotebook, ReadOnlySource } from "./extension-api";
/** UI activity never carries full frozen note bodies or provider responses. */
export type DigestWorkflowRunSummary = Omit<import("./digest-workflow").DigestWorkflowRun,"input"|"generated"> & {
  sourceCount: number; hasGenerated: boolean; warnings: string[];
};
export interface Profile {
  id: string;
  name: string;
  model: string;
  endpoint: string;
  prompt: string;
  glossaries: string[];
  /** Recognition effort. Older saved profiles without this field use fast. */
  quality?: "fast" | "balanced" | "careful";
  /** Missing source-specific fields inherit the General formatting defaults. */
  preserveFormatting?: boolean;
  /** Additional visual cues; an explicit empty string suppresses inherited cues. */
  formattingGuide?: string;
}
export interface FolderRule {
  /** Device-local extension overrides; shared source catalogs keep their v1 contract. */
  extensions?: Record<string, import("./extension-api").ExtensionConfiguration>;
  promptFiles?: Partial<Record<import("./prompt-files").PromptFileScope, import("./prompt-files").PromptFileRef>>;
  diagrams?: DiagramSettings;
  id: string;
  enabled: boolean;
  paused?: boolean;
  /** False means explicit Update only; the device's global automatic switch still applies. */
  autoRecognize?: boolean;
  /** Omitted inherits Reader; empty means the native Uncategorized category. */
  digestCategoryName?: string;
  /** Omitted values inherit this device's automatic-check defaults. */
  automaticCheck?: AutomaticCheckMode;
  automaticCheckRecentPages?: number;
  source: string;
  output: string;
  recursive: boolean;
  /** Opt in to other registered input formats inside a folder source. */
  includeDocuments?: boolean;
  exclude: string[];
  profileId: string;
  sharedId?: string;
  /** Stable shared notebook identities retained when individual sources join a folder. */
  notebookIds?: Record<string, string>;
  /** Last agreed portable settings; paths and execution preferences remain local. */
  sharedBaseline?: import("./catalog").PortableMirror;
  /** Local durable intent to retry a saved settings publication. */
  sharedPending?: boolean;
  /** Causal settings history detects concurrent offline edits across Sync delivery. */
  sharedRevision?: string;
  sharedAncestors?: string[];
}
export interface ConfigV1 {
  version: 1;
  extensions?: Record<string, import("./extension-api").ExtensionConfiguration>;
  promptFolder?: string;
  promptFiles?: Partial<Record<import("./prompt-files").PromptFileKind, import("./prompt-files").PromptFileRef>>;
  diagrams?: DiagramSettings;
  diagramImage?: DiagramImageSettings;
  diagramAttachmentsFolder?: string;
  /** Vault-relative default for newly configured sources and one-time jobs. */
  defaultOutput?: string;
  /** Local schedule for a Markdown digest of changed transcripts. */
  dailyDigest?: import("./daily-digest").DailyDigestSettings;
  /** Device-local manual digest defaults and refresh/transcribe/digest schedule. */
  digestWorkflow?: import("./digest-workflow").DigestWorkflowSettings;
  /** Shared vault-relative support-data folder; ordinary Markdown locator carries changes. */
  supportFolder?: string;
  /** Last storage-layout revision accepted on this device. */
  storageRevision?: string;
  profiles: Profile[];
  rules: FolderRule[];
  intervalMinutes: number;
  batchPages: number;
  continuous?: boolean;
  automaticCheck?: AutomaticCheckMode;
  automaticCheckRecentPages?: number;
  showPageHeadings?: boolean;
  /** Default semantic instructions used by whole-document cleanup. */
  cleanupPrompt?: string;
  promptLibrary?: PromptRevision[];
  promptDefaults?: Partial<Record<PromptScope, { ref: PromptRef; previousText?: string }>>;
  /** Last agreed portable defaults; device-specific execution state stays local. */
  sharedPreferencesBaseline?: {
    profile: Pick<Profile, "model" | "endpoint" | "prompt" | "glossaries" | "quality" | "preserveFormatting" | "formattingGuide">;
    cleanupPrompt?: string;
    showPageHeadings: boolean;
    promptFiles?: Partial<Record<import("./prompt-files").PromptFileKind,import("./prompt-files").PromptFileRef>>;
    diagrams?: DiagramSettings;
  };
  sharedPreferencesRevision?: string;
  sharedPreferencesAncestors?: string[];
  sharedPreferencesPending?: boolean;
}
export type PageChoices = Record<string, { version: string; enabled: boolean }>;
export interface TranscriptionOptions {
  pageProcessors?: PageChoices;
  promptFile?: import("./prompt-files").PromptFileRef;
  recursive?: boolean;
  output?: string;
  profileId?: string;
  prompt?: PromptRef;
}
export interface RecognitionRun {
  pageProcessors?: PageChoices;
  profile: Profile;
  prompt?: PromptRef;
  promptFile?: PromptFileSnapshot;
}
export interface PromptFileSnapshot {
  path: string;
  id?: string;
  text: string;
  hash: string;
}
export type PromptFileProvenance = Omit<PromptFileSnapshot,"text">;
export interface DiagramSettings {
  mode?: "off" | "extract" | "generate";
  prompt?: import("./prompt-files").PromptFileRef;
  preferGenerated?: boolean;
}
export interface DiagramImageSettings { endpoint: string; model: string; dailyLimit: number }
export interface DiagramReviewRequest {
  originalPath: string;
  fingerprint: string;
  jobId?: string;
  promptFile?: import("./prompt-files").PromptFileRef;
  instructions?: string;
}
export interface TranscriptDiagram {
  id: string;
  pageId: string;
  fingerprint: string;
  bounds: [number, number, number, number];
  originalPath: string;
  originalHash?: string;
  generatedPath?: string;
  selected: "original" | "generated";
  jobId?: string;
  issue?: string;
  /** No image request was sent; Update may resume after connection or quota changes. */
  generationPending?: boolean;
}
export interface SourceRegistration {
  ruleId: string;
  status: "added" | "existing" | "overlap";
}
export interface PromptLibraryControls {
  getSnapshot(): { revisions: readonly PromptRevision[]; defaults: Partial<Record<PromptScope, PromptRef>> };
  save(draft: Pick<PromptRevision, "id" | "name" | "scope" | "text">, expectedRevision: number): Promise<void>;
  duplicate(ref: PromptRef, name: string): Promise<void>;
  setDefault(scope: PromptScope, ref?: PromptRef): Promise<void>;
}
export interface SourceEntry {
  path: string;
  relative: string;
  ruleId: string;
  profileId: string;
  output: string;
  size: number;
  mtime: number;
  /** Adapter-specific freshness token, including desktop ctime and inode. */
  revision?: string;
  /** Explicit local run, outside the configured mirrors. */
  oneTime?: true;
  documentFormat?: string;
  run?: RecognitionRun;
}
export type ItemStatus =
  | "queued"
  | "checking"
  | "recognizing"
  | "current"
  | "failed"
  | "partial"
  | "missing"
  | "conflict"
  | "excluded";
export interface TranscriptPage {
  fingerprint: string;
  text: string;
  recipe: string;
  number: number;
  legacyRenderHash?: string;
  blank?: boolean;
  recognition?: RecognitionMetadata;
}
export interface RecognitionMetadata {
  provider: "api" | "subscription";
  model: string;
  quality: "fast" | "balanced" | "careful";
  recognizedAt: string;
  promptHash: string;
  glossaryHash: string;
  promptRevision?: PromptRef;
  promptFile?: PromptFileProvenance;
  diagrams?: TranscriptDiagram[];
  diagramExtractionVersion?: 1;
  diagramIssue?: string;
}
export interface DeviceOcrPage { fingerprint: string; text: string }
export interface CleanedPage { fingerprint: string; baseText: string; text: string }
/** Human/presentation edits are separate from immutable recognition results. */
export interface EditedPage { fingerprint: string; baseText: string; text: string }
export interface PageEditConflict {
  fingerprint: string;
  number: number;
  baseText: string;
  editedText: string;
  recognizedText: string;
  reason: string;
  proposedText?: string;
}
export interface DocumentCleanup {
  updatedAt: string;
  inputHash: string;
  outputHash: string;
  model: string;
  quality: "careful";
  provider: "api" | "subscription";
  basePages: PageDescriptor[];
  stale?: boolean;
  promptRevision?: PromptRef;
  promptFile?: PromptFileProvenance;
}
export interface PageIssue {
  fingerprint: string;
  number: number;
  status: "failed" | "skipped";
  kind: string;
  reason: string;
  attempts: number;
  /** Failed explicit reprocessing retained an earlier same-fingerprint result. */
  force?: boolean;
  updatedAt: string;
  run?: RecognitionRun;
}
export interface NotebookState {
  /** Diagram presentation choices are separate from immutable recognition. */
  diagramOverrides?: Record<string,TranscriptDiagram>;
  promptRun?: RecognitionRun;
  id: string;
  source: string;
  ruleId: string;
  /** Device-local binding for explicit runs outside the saved source rules. */
  oneTime?: { profileId: string };
  /** Omitted for native Supernote notebooks and legacy saved state. */
  documentFormat?: string;
  output: string;
  revision: string;
  order: string[];
  desired: PageDescriptor[];
  pages: Record<string, TranscriptPage>;
  deviceOcr?: Record<string, DeviceOcrPage>;
  cleanedPages?: Record<string, CleanedPage>;
  editedPages?: Record<string, EditedPage>;
  editConflicts?: Record<string, PageEditConflict>;
  /** One current publication baseline; not an accumulating document history. */
  publishedText?: string;
  cleanup?: DocumentCleanup;
  status: ItemStatus;
  paused?: boolean;
  error?: string;
  lastSaved?: string;
  /** Latest publication excerpt and hash per recent local calendar day. */
  digestPublications?: Record<string, import("./daily-digest").DailyDigestPublication>;
  lastAutomaticCheck?: string;
  lastFullCheck?: string;
  lastFullCheckRevision?: string;
  lastCheckMode?: AutomaticCheckMode;
  lastAutomaticPolicy?: string;
  automaticPending?: string[];
  publishedHash?: string;
  /** Last inventory published or adopted from a locally observed snapshot. */
  publishedPages?: PageDescriptor[];
  /** An explicitly selected per-notebook mirror destination. */
  outputOverride?: string;
  profileOutdated?: boolean;
  legacy?: boolean;
  historyRevision?: string;
  forcePending?: string[];
  priorityPages?: string[];
  pageIssues?: Record<string, PageIssue>;
  pageAttempts?: Record<string, { fingerprint: string; count: number }>;
  /** Old failures did not retain a reliable page ID. Explicit notebook retry only. */
  legacyPageFailure?: string;
  executionIssue?: { scope: "source" | "batch"; reason: string; recipe?: string; code?: string };
  retryRun?: RecognitionRun;
}
export interface QueueTask {
  source: string;
  force: boolean;
  /** One-time user request; stripped after restart. */
  manual?: boolean;
  priority?: number;
  modified?: number;
  pageIds?: string[];
  /** Explicit run settings retained for an intentional resume. */
  run?: RecognitionRun;
}
export interface QueueView {
  working?: { source: string; number?: number; total?: number; stage: string };
  waiting: string[];
  paused: string[];
  attention: string[];
}
export interface NotebookChoice {
  source: string;
  relative: string;
  existingTranscripts: string[];
}
export interface Store {
  version: 1;
  diagramJobs?: Record<string, import("./diagrams").DiagramJob & { prompt?: PromptFileSnapshot }>;
  promptSnapshots?: Record<string, PromptFileSnapshot>;
  notebooks: Record<string, NotebookState>;
  queue: QueueTask[];
  sourceIssues?: Record<string, { source: string; reason: string; observedAt: string }>;
  lastChecked?: string;
  history: string[];
}
export interface Progress {
  activeSource?: string;
  activePage?: { source: string; number: number; total: number };
  stage: string;
  detail: string;
  checked: number;
  total: number;
  recognized: number;
  reused: number;
  pending: number;
  running: boolean;
  paused: boolean;
  budgetBlocked?: string;
  executionBlocked?: string;
  /** Saved state is unreadable or could not be written; Update cannot clear this guard. */
  stateBlocked?: string;
  activePages?: number[];
  renderingContext?: boolean;
  manualSources?: string[];
}
export interface QueueEstimate {
  pages: number;
  usd?: number;
  reservationUsd?: number;
  samples: number;
  provisional: boolean;
  seconds?: number;
  requests: number;
}
export type QueuedOperation =
  | {kind:"cleanup";source:string;options:NonNullable<Parameters<Controller["cleanupDocument"]>[1]>}
  | {kind:"processor";source:string;processorId:string;registration:number;options:import("./extension-api").SourceProcessorRunOptions}
  | {kind:"reprocess";source:string;range:string;outdatedOnly:boolean}
  | {kind:"digest";options:Partial<import("./digest-workflow").DigestWorkflowSettings>}
  | {kind:"diagram";source:string;pageId:string;id:string;review?:DiagramReviewRequest}
  | {kind:"retry-digest";runId:string;options:{copy?:boolean;allowRequest?:boolean}}
  | {kind:"retry-page";source:string;pageId:string}
  | {kind:"retry-notebook";source:string}
  | {kind:"transcribe";selection:SourceSelection;options:TranscriptionOptions}
  | {kind:"update"};

export interface OperationRow {
  id:string;
  label:string;
  source?:string;
  status:"waiting"|"running"|"failed"|"paused";
  error?:string;
}

export interface Controller {
  readonly operationQueue?: readonly OperationRow[];
  queueOperation?(operation:QueuedOperation):boolean;
  cancelOperation?(id:string):void;
  resumeOperation?(id:string):void;
  readonly extensionUi?:import("./extension-ui").ExtensionUiController;
  sourceFormat?(path:string):string|undefined;
  readonly documentInputsAvailable?:boolean;
  readonly sharedSettingsIssues?: { ruleId: string; name: string; fields: string[]; reason: string }[];
  readonly globalPreferencesIssue?: { fields: string[]; reason: string };
  refreshSharedSettings?(): Promise<void>;
  resolveSharedSettings?(ruleId: string, choice: "local" | "remote"): Promise<void>;
  resolveSharedPreferences?(choice: "local" | "remote"): Promise<void>;
  readonly platform: "desktop" | "nomad";
  concurrency: number;
  /** Device-local retries after confirmed transient provider failures; zero disables them. */
  transientRetries: number;
  provider: "api" | "subscription";
  showPageHeadings: boolean;
  readonly subscriptionStatus: { connected: boolean; status: string; email?: string };
  readonly subscriptionUsage: { requests: number; pages: number; inputTokens: number; outputTokens: number; unconfirmed: number; todayRequests: number; dailyLimit: number; day: string; bySource?: { source: string; model: string; requests: number; pages: number; inputTokens: number; outputTokens: number }[] };
  connectSubscription(): Promise<void>;
  finishSubscriptionLogin(): Promise<void>;
  disconnectSubscription(): Promise<void>;
  listModels(): Promise<{ id: string; name: string }[]>;
  listSharedMirrors(): Promise<{ id: string; name: string }[]>;
  queueEstimate(source?: string): QueueEstimate;
  readonly queueView: QueueView;
  prioritizeNotebook(source: string): Promise<void>;
  excludeNotebook(source: string): Promise<void>;
  listNotebookChoices(
    rule: FolderRule,
    findExisting?: boolean,
  ): Promise<NotebookChoice[]>;
  readonly costs: CostSnapshot;
  saveCostSettings(settings: CostSettings): Promise<void>;
  resolveUnconfirmedCosts(): Promise<void>;
  aiEnabled: boolean;
  config: ConfigV1;
  store: Store;
  readonly displayStore?: Store;
  progress: Progress;
  apiKey: string;
  autoEnabled: boolean;
  saveConfig(): Promise<void>;
  storagePreferences?(): {hideInExplorer:boolean;excludeFromSearch:boolean};
  setStoragePreferences?(preferences:{hideInExplorer:boolean;excludeFromSearch:boolean}):Promise<void>;
  subscribe(listener: () => void): () => void;
  update(): Promise<void>;
  registerSource?(selection: SourceSelection): Promise<SourceRegistration>;
  transcribeSelection?(selection: SourceSelection, options?: TranscriptionOptions): Promise<void>;
  readonly dailyDigestSettings?: import("./daily-digest").DailyDigestSettings;
  readonly dailyDigestStatus?: { running: boolean; message: string; issue?: string };
  retryDailyDigest?(): Promise<void>;
  readonly digestWorkflowSettings?: import("./digest-workflow").DigestWorkflowSettings;
  readonly digestRefreshOptions?: {value: "none"|"local"|"cloud"|"wifi"; label: string; available: boolean; reason?: string}[];
  readonly digestWorkflowStatus?: {
    running: boolean; stage: string; issue?: string; nextRun?: string;
    runs: DigestWorkflowRunSummary[];
  };
  saveDigestWorkflowSettings?(settings: import("./digest-workflow").DigestWorkflowSettings): Promise<void>;
  generateDigest?(options?: Partial<import("./digest-workflow").DigestWorkflowSettings>): Promise<unknown>;
  retryDigestRun?(id: string, options?: {copy?: boolean; allowRequest?: boolean}): Promise<unknown>;
  readonly promptLibrary?: PromptLibraryControls;
  readonly promptFiles?: import("./prompt-files").PromptFilesPort;
  readonly diagramImageSettings?: DiagramImageSettings;
  diagramImageApiKey?: string;
  saveDiagramImageSettings?(settings: DiagramImageSettings): void;
  diagramEntries?(source: string): TranscriptDiagram[];
  retryDiagram?(source: string, pageId: string, id: string, review?: DiagramReviewRequest): Promise<void>;
  selectDiagramVersion?(source: string, pageId: string, id: string, version: "original" | "generated"): Promise<void>;
  adjustDiagramCrop?(source: string, pageId: string, id: string, bounds: [number,number,number,number]): Promise<void>;
  requestRecognitionNow(target: { source?: string; ruleId?: string }): Promise<void>;
  pause(): void;
  resume(): Promise<void>;
  retry(): Promise<void>;
  retryPage(source: string, pageId: string): Promise<void>;
  skipPage(source: string, pageId: string): Promise<void>;
  retryNotebook(source: string): Promise<void>;
  forceUpdate?(source: string, options?: {reRecognizeAll?:boolean}): Promise<{backup?:string}>;
  forceUpdateEstimate?(source:string,reRecognizeAll?:boolean):QueueEstimate;
  setSourcePaused(ruleId: string, paused: boolean): Promise<void>;
  setNotebookPaused(source: string, paused: boolean): Promise<void>;
  resumeSourceFolder(ruleId: string): Promise<void>;
  resumeNotebook(source: string): Promise<void>;
  preview(path: string, page: number): Promise<string>;
  manual(path: string, range: string, force?: boolean): Promise<void>;
  reprocessPages(source: string, range: string, outdatedOnly?: boolean): Promise<void>;
  reprocessEstimate?(source: string, range: string, outdatedOnly?: boolean): QueueEstimate;
  cleanupEstimate(source: string, options?: { model?: string; extraInstructions?: string; removePageComments?: boolean; prompt?: PromptRef; promptFile?: import("./prompt-files").PromptFileRef }): QueueEstimate;
  cleanupDocument(source: string, options?: { saveCopy?: boolean; copyPath?: string; model?: string; extraInstructions?: string; removePageComments?: boolean; prompt?: PromptRef; promptFile?: import("./prompt-files").PromptFileRef }): Promise<void>;
  pageSelectionPreview?(source: string, start?: number, count?: number): Promise<{ number: number; text: string; origin: "device-ocr" | "recognized" | "empty" }[]>;
  lastVersion?(source: string): Promise<{ path: string; createdAt: string } | undefined>;
  restoreLastVersion?(source: string): Promise<void>;
  storageSummary?(): Promise<{ historyFiles: number; cacheFiles: number; bytes: number; removableFiles: number; removableBytes: number }>;
  pruneStorage?(): Promise<{ removedFiles: number; removedBytes: number }>;
  openOutput(path: string): Promise<void>;
  getReconciliationConflicts(source: string): (PageEditConflict & { pageId: string })[];
  resolveReconciliationConflict(source: string, pageId: string, choice: "keep-edits" | "use-recognition" | "use-proposal", expectedFingerprint: string, expectedEditedText: string): Promise<void>;
  previewTranscriptRecovery(source: string): Promise<{ current: string; generated: string; output: string; revision: string }>;
  resolveTranscriptConflict(source: string, action: "replace" | "keep", expectedCurrent: string, expectedRevision?: string): Promise<{ backup?: string; output: string }>;
}
import type { CostSettings, CostSnapshot } from "./cost";
import type { PromptRef, PromptRevision, PromptScope } from "./prompt-library.mjs";
