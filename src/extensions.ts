import type {
  ExtensionConfiguration, ExtensionDescription, ExtensionSettings, FileInputExtension,
  PageProcessorExtension, SourceProcessorExtension, TranscriptsExtension,
} from "./extension-api";
import { validPromptFileRef } from "./prompt-diagram-contracts.mjs";
import { checkedUiContributions, validateUiFieldValues } from "./extension-ui-contracts";

const ID = /^[a-z][a-z0-9-]{0,79}$/;
const text = (value: unknown, maximum: number) => typeof value === "string" && !!value.trim() && value.length <= maximum;
const record = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

/** Finite JSON only; canonical key order makes option hashes portable. */
export function extensionSettings(value: unknown): ExtensionSettings {
  let nodes=0;
  const visit=(item: any, depth: number): any=>{
    if(++nodes>2000||depth>12)throw Error("Extension options are too deeply nested or too large.");
    if(item===null||typeof item==="boolean"||typeof item==="string"&&item.length<=20000)return item;
    if(typeof item==="number"&&Number.isFinite(item))return item;
    if(Array.isArray(item))return item.map(child=>visit(child,depth+1));
    if(record(item)){
      const out:Record<string,any>={};
      for(const key of Object.keys(item).sort()){
        if(!key||key.length>200||["__proto__","constructor","prototype"].includes(key))throw Error("Invalid extension option key.");
        out[key]=visit(item[key],depth+1);
      }
      return out;
    }
    throw Error("Extension options must contain only finite JSON values.");
  };
  if(!record(value))throw Error("Extension options must be an object.");
  const result=visit(value,0);
  if(JSON.stringify(result).length>40000)throw Error("Keep extension options within 40,000 characters.");
  return result;
}
export function checkedExtensionConfiguration(value: unknown): ExtensionConfiguration {
  if(!record(value)||Object.keys(value).some(key=>!["enabled","settings","promptFile"].includes(key))||
    value.enabled!==undefined&&typeof value.enabled!=="boolean"||
    value.promptFile!==undefined&&!validPromptFileRef(value.promptFile))throw Error("Invalid extension configuration.");
  return {...(value.enabled!==undefined?{enabled:value.enabled}:{}),
    ...(value.settings!==undefined?{settings:extensionSettings(value.settings)}:{}),
    ...(value.promptFile?{promptFile:JSON.parse(JSON.stringify(value.promptFile))}: {})};
}
export function checkedExtensionConfigurations(value: unknown): Record<string,ExtensionConfiguration> {
  if(!record(value)||Object.keys(value).length>100)throw Error("Invalid saved extension configuration.");
  return Object.fromEntries(Object.entries(value).map(([id,config])=>{
    if(!ID.test(id))throw Error("Invalid extension id.");
    return [id,checkedExtensionConfiguration(config)];
  }));
}
export function frozen<T>(value:T):T {
  if(value&&typeof value==="object"){
    Object.freeze(value);
    for(const child of Object.values(value))frozen(child);
  }
  return value;
}
type Entry = { definition: TranscriptsExtension; builtin: boolean; token: object; registration:number };
export interface ResolvedProcessor<T extends PageProcessorExtension|SourceProcessorExtension> {
  definition:T;
  settings:Readonly<ExtensionSettings>;
  prompt?:string;
  /** Included in the page recipe / whole-source request recipe. */
  identity: {id:string;version:string;settings:Readonly<ExtensionSettings>;prompt?:string};
  assertCurrent():void;
}

/** One registry per host instance. Registrations never change a running snapshot. */
export class ExtensionRegistry {
  private entries=new Map<string,Entry>();
  private disposed=false;
  private sequence=0;
  private listeners=new Set<()=>void>();
  subscribe(listener:()=>void){this.assertOpen();this.listeners.add(listener);return ()=>this.listeners.delete(listener);}
  private emit(){for(const listener of [...this.listeners])try{listener();}catch{/* Isolate a consumer's lifecycle failure. */}}
  register(definition:TranscriptsExtension,builtin=false):()=>void {
    this.assertOpen();
    if(!definition||!ID.test(definition.id)||!text(definition.version,80)||!/^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/.test(definition.version)||!text(definition.name,120)||
      definition.description!==undefined&&!text(definition.description,2000)||
      definition.validateSettings!==undefined&&typeof definition.validateSettings!=="function")throw Error("Invalid extension manifest.");
    if(this.entries.has(definition.id))throw Error(`An extension already owns id ${definition.id}.`);
    if(definition.defaults!==undefined)extensionSettings(definition.defaults);
    if(definition.kind==="input"&&definition.ui?.settings?.placements.some(place=>place!=="settings"))throw Error("File input settings contribute only to global Settings.");
    if(definition.kind!=="source"&&definition.ui?.actions?.some(action=>action.intent==="open-source-processor"))throw Error("Only source processors can contribute a source processing action.");
    if(definition.kind==="input"){
      if(!Array.isArray(definition.extensions)||!definition.extensions.length||definition.extensions.length>30||
        definition.extensions.some(ext=>typeof ext!=="string"||!/^(?:\.[a-z0-9][a-z0-9-]{0,15}){1,3}$/.test(ext))||
        new Set(definition.extensions).size!==definition.extensions.length||
        !Array.isArray(definition.platforms)||!definition.platforms.length||definition.platforms.some(p=>!["desktop","nomad"].includes(p))||
        !["image","none"].includes(definition.preview)||definition.content!==undefined&&!["image","text","mixed"].includes(definition.content)||typeof definition.createReader!=="function")throw Error("Invalid file input extension.");
      for(const entry of this.entries.values())if(entry.definition.kind==="input"&&
        definition.platforms.some(p=>entry.definition.kind==="input"&&entry.definition.platforms.includes(p))&&
        definition.extensions.some(ext=>entry.definition.kind==="input"&&entry.definition.extensions.some(owned=>ext.endsWith(owned)||owned.endsWith(ext))))
        throw Error("A registered file input already owns this suffix on the selected platform.");
    }else if(definition.kind==="page"){
      if(!definition.prepare&&!definition.process||definition.prepare!==undefined&&typeof definition.prepare!=="function"||
        definition.process!==undefined&&typeof definition.process!=="function"||
        definition.order!==undefined&&(!Number.isInteger(definition.order)||Math.abs(definition.order)>10000)||
        definition.enabledByDefault!==undefined&&typeof definition.enabledByDefault!=="boolean")throw Error("Invalid page processor extension.");
      if(definition.responseFeatures!==undefined&&(!Array.isArray(definition.responseFeatures)||definition.responseFeatures.length>1||
        definition.responseFeatures.some(feature=>feature!=="diagram-regions")))throw Error("Unknown page response feature.");
    }else if(definition.kind==="source"){
      if(definition.output!=="copy"||typeof definition.prepare!=="function"||definition.process!==undefined&&typeof definition.process!=="function")throw Error("Invalid source processor extension.");
    }else throw Error("Unknown extension kind.");
    const copied=Object.freeze({...definition,...(definition.ui!==undefined?{ui:checkedUiContributions(definition.ui)}:{}),...(definition.defaults?{defaults:frozen(extensionSettings(definition.defaults))}:{}),
      ...(definition.kind==="input"?{extensions:Object.freeze([...definition.extensions]),platforms:Object.freeze([...definition.platforms])}:{}),
      ...(definition.kind==="page"&&definition.responseFeatures?{responseFeatures:Object.freeze([...definition.responseFeatures])}:{})}) as TranscriptsExtension;
    const token={};this.entries.set(copied.id,{definition:copied,builtin,token,registration:++this.sequence});
    this.emit();
    let removed=false;
    return ()=>{if(!removed&&this.entries.get(copied.id)?.token===token){this.entries.delete(copied.id);removed=true;this.emit();}};
  }
  list():ExtensionDescription[]{
    return [...this.entries.values()].map(({definition:d,builtin})=>({id:d.id,version:d.version,name:d.name,kind:d.kind,builtin,...(d.description?{description:d.description}:{})}));
  }
  inputDefinitions(platform:"desktop"|"nomad"):FileInputExtension[]{
    this.assertOpen();
    return [...this.entries.values()].map(e=>e.definition).filter((d):d is FileInputExtension=>d.kind==="input"&&d.platforms.includes(platform));
  }
  isBuiltin(id:string){return this.get(id).builtin;}
  definition(id:string){return this.get(id).definition;}
  registration(id:string){return this.get(id).registration;}
  assertRegistered(definition:TranscriptsExtension){
    if(this.get(definition.id).definition!==definition)throw Error(`Extension ${definition.name} was replaced during processing.`);
  }
  async pages(global:Record<string,ExtensionConfiguration>={},local:Record<string,ExtensionConfiguration>={},
    resolvePrompt:(ref:NonNullable<ExtensionConfiguration["promptFile"]>)=>Promise<string>):Promise<ResolvedProcessor<PageProcessorExtension>[]> {
    const entries=[...this.entries.values()].filter(e=>e.definition.kind==="page")
      .sort((a,b)=>((a.definition as PageProcessorExtension).order??0)-((b.definition as PageProcessorExtension).order??0)||(a.definition.id<b.definition.id?-1:1));
    const out:ResolvedProcessor<PageProcessorExtension>[]=[];
    for(const entry of entries){
      const d=entry.definition as PageProcessorExtension,config=this.configuration(d.id,global,local);
      if(!(config.enabled??d.enabledByDefault??false))continue;
      out.push(await this.resolve(entry,config,resolvePrompt) as ResolvedProcessor<PageProcessorExtension>);
    }
    return out;
  }
  async source(id:string,global:Record<string,ExtensionConfiguration>,local:Record<string,ExtensionConfiguration>,
    options:ExtensionConfiguration,resolvePrompt:(ref:NonNullable<ExtensionConfiguration["promptFile"]>)=>Promise<string>):Promise<ResolvedProcessor<SourceProcessorExtension>> {
    const entry=this.get(id);
    if(entry.definition.kind!=="source")throw Error("Choose a registered source processor.");
    const config=this.configuration(id,global,local,options);
    if(config.enabled===false)throw Error(`${entry.definition.name} is disabled. Enable it before running.`);
    return await this.resolve(entry,config,resolvePrompt) as ResolvedProcessor<SourceProcessorExtension>;
  }
  configuration(id:string,global:Record<string,ExtensionConfiguration>={},local:Record<string,ExtensionConfiguration>={},override?:ExtensionConfiguration):ExtensionConfiguration {
    const d=this.get(id).definition;
    const a=checkedExtensionConfiguration(global[id]??{}),b=checkedExtensionConfiguration(local[id]??{}),c=checkedExtensionConfiguration(override??{});
    const config={enabled:d.kind==="page"?(d.enabledByDefault??false):true,...a,...b,...c,settings:extensionSettings({...d.defaults,...a.settings,...b.settings,...c.settings})};
    d.validateSettings?.(frozen(config.settings));
    validateUiFieldValues(d.ui?.settings?.fields,config);
    return config;
  }
  dispose(){this.disposed=true;this.entries.clear();this.emit();this.listeners.clear();}
  private get(id:string):Entry {
    this.assertOpen();const entry=this.entries.get(id);
    if(!entry)throw Error(`Extension ${id} is unavailable. Enable its provider and retry.`);
    return entry;
  }
  private assertOpen(){if(this.disposed)throw Error("The Transcripts extension host has closed.");}
  private async resolve(entry:Entry,config:ExtensionConfiguration,resolvePrompt:(ref:NonNullable<ExtensionConfiguration["promptFile"]>)=>Promise<string>):Promise<ResolvedProcessor<any>> {
    const d=entry.definition;
    const prompt=config.promptFile?await resolvePrompt(config.promptFile):undefined;
    if(prompt!==undefined&&(!text(prompt,20000)))throw Error(`The prompt for ${d.name} is empty or too large.`);
    const settings=frozen(extensionSettings(config.settings??{}));
    const assertCurrent=()=>{this.assertOpen();if(this.entries.get(d.id)?.token!==entry.token)throw Error(`Extension ${d.name} was removed or replaced during processing. Saved content is preserved.`);};
    assertCurrent();
    return {definition:d,settings,...(prompt!==undefined?{prompt}:{}),identity:{id:d.id,version:d.version,settings,...(prompt!==undefined?{prompt}:{})},assertCurrent};
  }
}

export function checkedProcessorText(value:unknown,maximum=250000):string {
  if(typeof value!=="string"||value.length>maximum||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw Error("A processor returned invalid or oversized Markdown.");
  // Managed page/frontmatter delimiters belong to the host, not a page hook.
  if(/<!--\s*(?:supernote|nomad|transcript-page)[^>]*-->/i.test(value))throw Error("A processor returned reserved transcript markers.");
  return value;
}
export function checkedProcessorImage(value:unknown):string {
  if(typeof value!=="string"||value.length>24*1024*1024||!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(value))throw Error("A processor returned an invalid page image. Use a bounded PNG, JPEG or WebP data URL.");
  return value;
}

/** Cooperative cancellation also releases the host if a hook ignores its signal. */
export async function runExtensionHook<T>(signal:AbortSignal,operation:()=>T|Promise<T>):Promise<T> {
  if(signal.aborted)throw Error("Extension processing was cancelled.");
  let abort:()=>void=()=>{};
  const cancelled=new Promise<never>((_,reject)=>{abort=()=>reject(Error("Extension processing was cancelled."));signal.addEventListener("abort",abort,{once:true});});
  try{return await Promise.race([cancelled,Promise.resolve().then(()=>{if(signal.aborted)throw Error("Extension processing was cancelled.");return operation();})]);}
  finally{signal.removeEventListener("abort",abort);}
}
