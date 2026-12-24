/** Standalone public contract. Type-only: no host, Obsidian or Node dependencies. */
export type AutomaticCheckMode = "new" | "recent" | "all";
export interface PromptFileRef { path:string; id?:string }
export interface SourceSelection { path:string; kind:"file"|"folder" }
export interface PageDescriptor { id:string; number:number; fingerprint:string }
export interface NotebookCheckOptions {
  mode:AutomaticCheckMode;
  recentPages:number;
  previous:PageDescriptor[];
  pendingPageIds?:string[];
}
export interface NotebookDescriptor {
  path:string;
  revision:string;
  pages:PageDescriptor[];
  width:number;
  height:number;
  fileId?:string;
  checkMode?:AutomaticCheckMode;
  checkedPageIds?:string[];
}
export interface OpenNotebook {
  descriptor:NotebookDescriptor;
  render(pageNumber:number):Promise<string>;
  fork?():Promise<OpenNotebook>;
  renderMany?(pageNumbers:number[]):Promise<string[]>;
  readOcr?(pageNumber:number):Promise<string|undefined>;
  /** Authoritative source text; extracted locally without a model. */
  readText?(pageNumber:number):Promise<string|undefined>;
  readOcrMany?(pageNumbers:number[]):Promise<(string|undefined)[]>;
  close():void;
}
export interface ReadOnlySource {
  supportsDocument?(path:string):boolean;
  documentFormat?(path:string):string|undefined;
  list(folder:string,recursive:boolean,exclude:string[]):Promise<{path:string;size:number;mtime:number}[]>;
  revision(path:string):Promise<string>;
  open(path:string,options?:NotebookCheckOptions):Promise<OpenNotebook>;
  preview?(path:string,pageNumber:number):Promise<string>;
}

export type ExtensionPlatform = "desktop" | "nomad";
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type ExtensionSettings = { [key: string]: JsonValue };
export interface ExtensionConfiguration {
  enabled?: boolean;
  settings?: ExtensionSettings;
  promptFile?: PromptFileRef;
}
export interface ExtensionManifest {
  /** Stable lowercase id, e.g. acme-equations. Change version when behavior changes. */
  id: string;
  version: string;
  name: string;
  description?: string;
  defaults?: ExtensionSettings;
  /** Throw a useful error for invalid options. Called before any model request. */
  validateSettings?(settings: Readonly<ExtensionSettings>): void;
  /** Host-rendered contributions, with an optional lifecycle-managed custom settings view. */
  ui?: ExtensionUiContributions;
}

export type ExtensionUiPlacement = "settings" | "source-settings" | "details" | "source-row";
export interface ExtensionUiContext { view:ExtensionUiPlacement; source?:string; ruleId?:string }
export interface ExtensionActionContext extends ExtensionUiContext {
  readonly format?:string;
  readonly outputPath?:string;
  readonly sourceKind?:"file"|"folder";
  readonly hasTranscript:boolean;
  readonly complete:boolean;
  readonly busy:boolean;
  readonly aiEnabled:boolean;
  readonly signal:AbortSignal;
}
export type ExtensionSettingField = {
  key:string; label:string; description?:string; advanced?:boolean;
  placements?:readonly ("settings"|"source-settings")[];
} & (
  {type:"boolean"} |
  {type:"text"|"textarea";maxLength?:number;placeholder?:string} |
  {type:"number";min?:number;max?:number;step?:number} |
  {type:"select";options:readonly {value:string;label:string}[]}
);
export interface ExtensionSettingsContribution {
  placements:readonly ("settings"|"source-settings")[];
  title?:string;
  order?:number;
  enabledControl?:boolean;
  fields?:readonly ExtensionSettingField[];
  prompt?:{label?:string;scope?:"recognition"|"cleanup"|"diagram"|"digest"};
}
export type ExtensionActionIntent = "open-cleanup"|"open-diagrams"|"open-source-processor";
export interface ExtensionUiAction {
  id:string; label:string; icon?:string; order?:number;
  placements:readonly ("source-settings"|"details"|"source-row")[];
  requires?:readonly ("file"|"transcript"|"complete"|"idle"|"ai")[];
  /** A host workflow opens first; a paid request is not implied by showing the action. */
  intent?:ExtensionActionIntent;
  available?(context:Readonly<ExtensionActionContext>):{visible?:boolean;disabledReason?:string};
  run?(context:Readonly<ExtensionActionContext>):Promise<void>|void;
}
export interface ExtensionSettingsViewContext {
  readonly configuration:Readonly<ExtensionConfiguration>;
  readonly signal:AbortSignal;
  /** Update the host draft. The surrounding Save/Cancel controls own persistence. */
  update(configuration:ExtensionConfiguration):void;
}
export interface ExtensionSettingsView {
  id:string; title:string; description?:string;
  render(container:HTMLElement,context:ExtensionSettingsViewContext):void|(()=>void)|Promise<void|(()=>void)>;
}
export interface ExtensionUiContributions {
  settings?:ExtensionSettingsContribution;
  actions?:readonly ExtensionUiAction[];
  settingsViews?:readonly ExtensionSettingsView[];
}
export interface ExtensionUiActionDescription {
  id:string;label:string;icon?:string;order?:number;disabledReason?:string;
}
export interface ExtensionUiItem extends ExtensionDescription {
  registration:number;
  issue?:string;
  settings?:ExtensionSettingsContribution;
  configuration:ExtensionConfiguration;
  inheritedConfiguration:ExtensionConfiguration;
  localConfiguration?:ExtensionConfiguration;
  actions:readonly ExtensionUiActionDescription[];
  settingsViews:readonly {id:string;title:string;description?:string}[];
}
export interface ExtensionUiActionResult {intent?:ExtensionActionIntent;extensionId:string;source?:string}
export interface ExtensionUiHostV1 {
  readonly apiVersion:1;
  snapshot(context:ExtensionUiContext):readonly ExtensionUiItem[];
  invoke(extensionId:string,actionId:string,context:ExtensionUiContext,registration?:number):Promise<ExtensionUiActionResult>;
  mountView(extensionId:string,viewId:string,container:HTMLElement,configuration:ExtensionConfiguration,
    update:(configuration:ExtensionConfiguration)=>void,signal:AbortSignal,registration?:number):Promise<()=>void>;
}
export interface InputReaderContext {
  platform: ExtensionPlatform;
  reportProgress(stage: string, detail: string): void;
  settings: Readonly<ExtensionSettings>;
  signal: AbortSignal;
}
export interface FileInputExtension extends ExtensionManifest {
  kind: "input";
  /** Lowercase suffixes including the dot. A suffix has exactly one owner. */
  extensions: readonly string[];
  platforms: readonly ExtensionPlatform[];
  preview: "image" | "none";
  /** Authoritative selectable text can be extracted while AI is off. */
  content?: "image" | "text" | "mixed";
  /** Text-only readers supply readText; render may throw when preview is none. */
  createReader(context: InputReaderContext): ReadOnlySource;
}
export interface ProcessingContext {
  source: string;
  format: string;
  settings: Readonly<ExtensionSettings>;
  /** Resolved immutable Markdown prompt body; never a live editor reference. */
  prompt?: string;
  signal: AbortSignal;
}
export interface PageProcessingContext extends ProcessingContext {
  page: Readonly<PageDescriptor>;
  image: string;
}
export interface PageProcessorExtension extends ExtensionManifest {
  kind: "page";
  order?: number;
  /** Uses the host's validated region protocol and attachment lifecycle. */
  responseFeatures?: readonly "diagram-regions"[];
  /** External processors are opt-in unless this is explicitly true. */
  enabledByDefault?: boolean;
  /** Prepare runs before dispatch; instructions are scoped to this target page. */
  prepare?(context: PageProcessingContext): Promise<{ instructions?: string; image?: string }> | { instructions?: string; image?: string };
  /** Pure Markdown transformation after the host validates the response envelope. */
  process?(context: PageProcessingContext & { text: string; variant: "recognized" | "reconciled" }): Promise<string> | string;
}
export interface SourceProcessingContext extends ProcessingContext {
  markdown: string;
  pages: readonly Readonly<PageDescriptor>[];
}
export interface SourceProcessorExtension extends ExtensionManifest {
  kind: "source";
  /** Ordinary developer processors produce a separate note, preserving the source. */
  output: "copy";
  prepare(context: SourceProcessingContext): Promise<string> | string;
  process?(context: SourceProcessingContext & { text: string }): Promise<string> | string;
}
export type TranscriptsExtension = FileInputExtension | PageProcessorExtension | SourceProcessorExtension;
export type ExtensionDescription = Pick<ExtensionManifest, "id" | "version" | "name" | "description"> & {
  kind: TranscriptsExtension["kind"];
  builtin: boolean;
};
export interface SourceProcessorRunOptions {
  copyPath?: string;
  model?: string;
  settings?: ExtensionSettings;
  promptFile?: PromptFileRef;
}
export interface TranscriptsExtensionsV1 {
  readonly apiVersion: 1;
  readonly capabilities: readonly ["file-inputs", "page-processors", "source-processors"];
  readonly ui?:ExtensionUiHostV1;
  register(extension: TranscriptsExtension): () => void;
  list(): readonly ExtensionDescription[];
  /** Device-local configuration. Overrides use the exact configured rule.source path. */
  configure(id: string, configuration: ExtensionConfiguration, source?: string): Promise<void>;
  configuration(id: string, source?: string): ExtensionConfiguration;
  processSource(id: string, source: string, options?: SourceProcessorRunOptions): Promise<void>;
  /** Submit a source processor to Queue. Returns its local job ID on admission, not completion. */
  enqueueSource?(id: string, source: string, options?: SourceProcessorRunOptions): string;
}
