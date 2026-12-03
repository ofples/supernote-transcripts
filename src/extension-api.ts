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
  register(extension: TranscriptsExtension): () => void;
  list(): readonly ExtensionDescription[];
  /** Device-local configuration. Overrides use the exact configured rule.source path. */
  configure(id: string, configuration: ExtensionConfiguration, source?: string): Promise<void>;
  configuration(id: string, source?: string): ExtensionConfiguration;
  processSource(id: string, source: string, options?: SourceProcessorRunOptions): Promise<void>;
}
