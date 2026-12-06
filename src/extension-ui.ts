import type { ExtensionConfiguration, ExtensionUiContext, ExtensionUiHostV1, SourceProcessorRunOptions } from "./extension-api";
import type { FolderRule } from "./types";

export interface ExtensionUiChange {id:string;configuration?:ExtensionConfiguration;expected?:ExtensionConfiguration|null;registration?:number}
/** UI adapter: staging joins the existing Save/Cancel transaction, without another save. */
export interface ExtensionUiController extends ExtensionUiHostV1 {
  stage(changes:readonly ExtensionUiChange[],context:ExtensionUiContext,targetRule?:FolderRule):()=>void;
  processSource(id:string,source:string,options?:SourceProcessorRunOptions,registration?:number):Promise<void>;
}
