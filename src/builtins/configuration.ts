import type { ExtensionConfiguration } from "../extension-api";
import type { ConfigV1, FolderRule } from "../types";
import { DEFAULT_CLEANUP_PROMPT } from "../cleanup.mjs";

export const hasLegacyConfiguration=(id:string)=>id==="diagrams"||id==="cleanup";
export function builtinConfigurationDefaults(id:string):ExtensionConfiguration {
  return id==="diagrams"?{settings:{mode:"off",preferGenerated:false}}:id==="cleanup"?{settings:{instructions:DEFAULT_CLEANUP_PROMPT}}:{};
}
/** Project legacy values without migrating or duplicating their storage. */
export function builtinLocalConfiguration(id:string,config:ConfigV1,rule?:FolderRule):ExtensionConfiguration|undefined {
  const target=rule??config;
  const settings:Record<string,string|boolean>={};
  if(id==="diagrams"){
    if(target.diagrams?.mode!==undefined)settings.mode=target.diagrams.mode;
    if(target.diagrams?.preferGenerated!==undefined)settings.preferGenerated=target.diagrams.preferGenerated;
  }else if(id==="cleanup"&&!rule&&config.cleanupPrompt!==undefined)settings.instructions=config.cleanupPrompt;
  const scope=id==="diagrams"?"diagram":"cleanup";
  const promptFile=target.promptFiles?.[scope]??(id==="diagrams"?target.diagrams?.prompt:undefined);
  return Object.keys(settings).length||promptFile?{...(Object.keys(settings).length?{settings}:{}),...(promptFile?{promptFile:{...promptFile}}:{})}:undefined;
}
export function applyBuiltinConfiguration(id:string,value:ExtensionConfiguration|undefined,config:ConfigV1,rule?:FolderRule){
  const target=rule??config,scope=id==="diagrams"?"diagram":"cleanup";
  if(value?.enabled!==undefined)throw Error("This built-in uses its feature settings rather than a separate enabled flag.");
  if(id==="diagrams"){
    const diagrams={...target.diagrams};delete diagrams.mode;delete diagrams.preferGenerated;delete diagrams.prompt;
    const mode=value?.settings?.mode,prefer=value?.settings?.preferGenerated;
    if(mode!==undefined)diagrams.mode=mode as "off"|"extract"|"generate";
    if(prefer!==undefined)diagrams.preferGenerated=prefer as boolean;
    target.diagrams=Object.keys(diagrams).length?diagrams:undefined;
  }else if(id==="cleanup"){
    if(rule&&value?.settings?.instructions!==undefined)throw Error("Cleanup instructions are global. Choose a source prompt note instead.");
    if(!rule){const instructions=value?.settings?.instructions;config.cleanupPrompt=typeof instructions==="string"?instructions.trim()||undefined:undefined;}
  }
  const bindings:NonNullable<ConfigV1["promptFiles"]>={...target.promptFiles};delete bindings[scope];
  if(value?.promptFile)bindings[scope]={...value.promptFile};
  target.promptFiles=Object.keys(bindings).length?bindings:undefined;
}
