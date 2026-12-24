import type { ExtensionActionContext, ExtensionConfiguration, ExtensionUiAction, ExtensionUiContext, ExtensionUiItem, SourceProcessorRunOptions } from "./extension-api";
import type { ConfigV1, FolderRule, NotebookState } from "./types";
import { ExtensionRegistry, checkedExtensionConfiguration, extensionSettings, frozen, runExtensionHook } from "./extensions";
import { applyBuiltinConfiguration, builtinConfigurationDefaults, builtinLocalConfiguration, hasLegacyConfiguration } from "./builtins/configuration";
import { validateUiFieldValues } from "./extension-ui-contracts";
import type { ExtensionUiChange, ExtensionUiController } from "./extension-ui";

interface UiHostPort {
  registry:ExtensionRegistry;
  config():ConfigV1;
  notebook(source:string):NotebookState|undefined;
  format(source:string):string|undefined;
  busy():boolean;
  canQueue?(source:string):boolean;
  aiEnabled():boolean;
  blocked():string|undefined;
  disposed():boolean;
  signal:AbortSignal;
  processSource(id:string,source:string,options?:SourceProcessorRunOptions):Promise<void>;
}
const clone=<T>(value:T):T=>value===undefined?value:JSON.parse(JSON.stringify(value));
const merge=(...layers:(ExtensionConfiguration|undefined)[]):ExtensionConfiguration=>{
  let out:ExtensionConfiguration={};
  for(const layer of layers)if(layer)out={...out,...layer,settings:extensionSettings({...out.settings,...layer.settings})};
  return out;
};
export function extensionLocalConfiguration(id:string,config:ConfigV1,rule?:FolderRule):ExtensionConfiguration|undefined {
  return hasLegacyConfiguration(id)?builtinLocalConfiguration(id,config,rule):(rule??config).extensions?.[id];
}
export function effectiveExtensionConfiguration(registry:ExtensionRegistry,id:string,config:ConfigV1,rule?:FolderRule):ExtensionConfiguration {
  if(!hasLegacyConfiguration(id))return registry.configuration(id,config.extensions??{},rule?.extensions??{});
  const result=merge(builtinConfigurationDefaults(id),builtinLocalConfiguration(id,config),rule?builtinLocalConfiguration(id,config,rule):undefined);
  validateUiFieldValues(registry.definition(id).ui?.settings?.fields,result);return result;
}
export function createExtensionUiHost(port:UiHostPort):ExtensionUiController {
  const assertOpen=()=>{if(port.disposed()||port.signal.aborted)throw Error("The Transcripts extension UI has closed.");};
  const ruleFor=(context:ExtensionUiContext)=>{
    if(!context||!["settings","source-settings","details","source-row"].includes(context.view))throw Error("Unknown extension UI placement.");
    if(context.view==="settings")return undefined;
    const config=port.config();
    const rule=context.ruleId?config.rules.find(item=>item.id===context.ruleId):config.rules.find(item=>item.source===context.source);
    if(rule&&context.view==="source-settings"&&context.source&&context.source!==rule.source)throw Error("The source changed while its settings were open.");
    if(context.ruleId&&!rule&&context.view==="source-settings")throw Error("This source is no longer configured.");
    return rule;
  };
  const actionContext=(context:ExtensionUiContext):Readonly<ExtensionActionContext>=>{
    assertOpen();const rule=ruleFor(context),source=context.source??rule?.source,state=source?port.notebook(source):undefined;
    if((context.view==="details"||context.view==="source-row")&&state&&context.ruleId&&context.ruleId!==state.ruleId)throw Error("This notebook belongs to a different source now.");
    if(context.source&&rule&&!state&&context.source!==rule.source)throw Error("The source no longer matches this view.");
    const format=source?port.format(source):undefined;
    return Object.freeze({...context,...(source?{source}:{}),...(format?{format}:{}),...(state?.output?{outputPath:state.output}:{}),
      ...(source?{sourceKind:state||format?"file" as const:"folder" as const}:{}),
      hasTranscript:!!state?.output&&state.desired.some(page=>state.pages[page.id]?.fingerprint===page.fingerprint),
      complete:!!state?.desired.length&&state.desired.every(page=>state.pages[page.id]?.fingerprint===page.fingerprint)&&!Object.keys(state.editConflicts??{}).length,
      busy:port.busy(),aiEnabled:port.aiEnabled(),signal:port.signal});
  };
  const availability=(action:ExtensionUiAction,context:Readonly<ExtensionActionContext>)=>{
    if(!action.placements.includes(context.view as any))return {visible:false};
    const required=action.requires??[];
    if(required.includes("file")&&context.sourceKind!=="file")return {visible:false};
    let disabledReason=required.some(requirement=>["idle","complete","ai"].includes(requirement))?port.blocked():undefined;
    // Only host-owned forms may defer completion checks. Custom callbacks
    // still require the exact availability declared by their extension.
    const deferred=context.busy && context.source && !action.run &&
      (action.intent==="open-cleanup"||action.intent==="open-source-processor") && port.canQueue?.(context.source);
    if(!disabledReason&&!deferred&&required.includes("transcript")&&!context.hasTranscript)disabledReason="Transcribe this source first.";
    if(!disabledReason&&!deferred&&required.includes("complete")&&!context.complete)disabledReason="Finish transcription and resolve page changes first.";
    if(!disabledReason&&!deferred&&required.includes("idle")&&context.busy)disabledReason="Wait for the current operation to finish.";
    if(!disabledReason&&required.includes("ai")&&!context.aiEnabled)disabledReason="Enable AI recognition first.";
    try{
      const extra=action.available?.(context);
      if(extra!==undefined&&(!extra||typeof extra!=="object"||extra.visible!==undefined&&typeof extra.visible!=="boolean"||
        extra.disabledReason!==undefined&&(typeof extra.disabledReason!=="string"||extra.disabledReason.length>2000)))throw Error("Invalid action availability.");
      return {visible:extra?.visible!==false,...(disabledReason||extra?.disabledReason?{disabledReason:disabledReason??extra?.disabledReason}:{})};
    }catch(error){return {visible:true,disabledReason:`This action is unavailable. ${error instanceof Error?error.message:String(error)}`.slice(0,2000)};}
  };
  const host:ExtensionUiController={
    apiVersion:1,
    snapshot(context){
      assertOpen();const config=port.config(),rule=ruleFor(context),current=actionContext(context);
      return port.registry.list().map(description=>{
        const definition=port.registry.definition(description.id),ui=definition.ui;
        let configuration:ExtensionConfiguration={},inheritedConfiguration:ExtensionConfiguration={},localConfiguration:ExtensionConfiguration|undefined,issue:string|undefined;
        try{
          inheritedConfiguration=hasLegacyConfiguration(definition.id)?merge(builtinConfigurationDefaults(definition.id),rule?builtinLocalConfiguration(definition.id,config):undefined):
            rule?port.registry.configuration(definition.id,config.extensions??{},{}):port.registry.configuration(definition.id,{},{});
          localConfiguration=clone(extensionLocalConfiguration(definition.id,config,rule));
          configuration=effectiveExtensionConfiguration(port.registry,definition.id,config,rule);
        }catch(error){issue=error instanceof Error?error.message:String(error);configuration={settings:clone(definition.defaults??{})};}
        const actions=(ui?.actions??[]).flatMap(action=>{
          const state=availability(action,current);
          if(action.intent==="open-source-processor"&&configuration.enabled===false)state.disabledReason=`Enable ${definition.name} before running.`;
          return state.visible?[{id:action.id,label:action.label,...(action.icon?{icon:action.icon}:{}),order:action.order??0,...(state.disabledReason?{disabledReason:state.disabledReason}:{})}]:[];
        }).sort((a,b)=>a.order-b.order||(a.id<b.id?-1:1));
        return {...description,registration:port.registry.registration(definition.id),...(issue?{issue}:{}),
          ...(ui?.settings?.placements.includes(context.view as any)?{settings:ui.settings}:{}),
          configuration:clone(configuration),inheritedConfiguration:clone(inheritedConfiguration),...(localConfiguration?{localConfiguration}:{}),
          actions,settingsViews:context.view==="settings"?(ui?.settingsViews??[]).map(view=>({id:view.id,title:view.title,...(view.description?{description:view.description}:{})})):[]};
      }).sort((a,b)=>(a.settings?.order??0)-(b.settings?.order??0)||(a.id<b.id?-1:1));
    },
    stage(changes,context,targetRule){
      assertOpen();if(port.busy())throw Error("Wait for current work before saving feature settings.");
      if(!Array.isArray(changes)||changes.length>100||new Set(changes.map(change=>change.id)).size!==changes.length)throw Error("Invalid feature settings draft.");
      const config=port.config(),currentRule=ruleFor(context);
      if(context.view!=="settings"&&!currentRule)throw Error("Save this source before changing its processing defaults.");
      if(targetRule&&(!currentRule||targetRule.id!==currentRule.id))throw Error("This source settings draft is no longer current.");
      const target=targetRule??currentRule??config;
      const plans=changes.map(change=>{
        const definition=port.registry.definition(change.id);
        if(!definition.ui?.settings?.placements.includes(context.view as any)&&!(context.view==="settings"&&definition.ui?.settingsViews?.length))throw Error(`${definition.name} does not contribute settings to this view.`);
        if(change.registration!==undefined&&change.registration!==port.registry.registration(change.id))throw Error(`${definition.name} was replaced. Reopen this form before saving.`);
        const current=extensionLocalConfiguration(change.id,config,currentRule);
        if(change.expected!==undefined&&JSON.stringify(current??null)!==JSON.stringify(change.expected))throw Error(`${definition.name} settings changed elsewhere. Reopen this form to review them.`);
        const value=change.configuration===undefined?undefined:checkedExtensionConfiguration(change.configuration);
        if(definition.kind==="input"&&currentRule)throw Error("File input settings are global.");
        if(definition.kind==="input"&&value?.promptFile)throw Error("File inputs do not use prompt notes.");
        const effective=hasLegacyConfiguration(change.id)?merge(builtinConfigurationDefaults(change.id),currentRule?builtinLocalConfiguration(change.id,config):undefined,value):
          port.registry.configuration(change.id,currentRule?config.extensions??{}:{},currentRule?{[change.id]:value??{}}:{},currentRule?undefined:value??{});
        definition.validateSettings?.(frozen(clone(effective.settings??{})));validateUiFieldValues(definition.ui?.settings?.fields,effective);
        return {id:change.id,value};
      });
      const before=new Map<string,unknown>();
      const keys=["extensions","diagrams","promptFiles",...(!currentRule?["cleanupPrompt"]:[])];
      for(const key of keys)before.set(key,(target as any)[key]);
      try{
        for(const plan of plans){
          if(hasLegacyConfiguration(plan.id))applyBuiltinConfiguration(plan.id,plan.value,config,currentRule?target as FolderRule:undefined);
          else{const values={...(target as ConfigV1|FolderRule).extensions};if(plan.value)values[plan.id]=clone(plan.value);else delete values[plan.id];
            target.extensions=Object.keys(values).length?values:undefined;}
        }
      }catch(error){for(const [key,value]of before)(target as any)[key]=value;throw error;}
      const applied=new Map(keys.map(key=>[key,(target as any)[key]]));let rolledBack=false;
      const slots:Record<string,string[]>={
        extensions:plans.filter(plan=>!hasLegacyConfiguration(plan.id)).map(plan=>plan.id),
        diagrams:plans.some(plan=>plan.id==="diagrams")?["mode","preferGenerated","prompt"]:[],
        promptFiles:plans.filter(plan=>hasLegacyConfiguration(plan.id)).map(plan=>plan.id==="diagrams"?"diagram":"cleanup"),
      };
      return ()=>{
        if(rolledBack)return;rolledBack=true;
        for(const[key,value]of before){
          const current=(target as any)[key],ours=applied.get(key);
          if(current===ours){(target as any)[key]=value;continue;}
          // A different feature may have saved into the same map while this save awaited I/O.
          // Restore only unchanged entries owned by this transaction, preserving those later edits.
          if(!slots[key]?.length)continue;
          const previous=value as Record<string,unknown>|undefined,changed=ours as Record<string,unknown>|undefined;
          const next={...current};let restored=false;
          for(const slot of slots[key])if(current?.[slot]===changed?.[slot]){
            if(previous&&Object.prototype.hasOwnProperty.call(previous,slot))next[slot]=previous[slot];else delete next[slot];restored=true;
          }
          if(restored)(target as any)[key]=Object.keys(next).length?next:undefined;
        }
      };
    },
    async invoke(extensionId,actionId,context,registration){
      assertOpen();const definition=port.registry.definition(extensionId),action=definition.ui?.actions?.find(item=>item.id===actionId);
      if(registration!==undefined&&registration!==port.registry.registration(extensionId))throw Error("This action provider was replaced. Reopen its view.");
      if(!action)throw Error("This action is no longer available. Reopen its view.");
      const current=actionContext(context),state=availability(action,current);
      if(action.intent==="open-source-processor"&&effectiveExtensionConfiguration(port.registry,extensionId,port.config(),ruleFor(context)).enabled===false)throw Error(`Enable ${definition.name} before running.`);
      if(!state.visible||state.disabledReason)throw Error(state.disabledReason??"This action is unavailable for the current source.");
      if(action.intent==="open-source-processor"&&definition.kind!=="source")throw Error("This action does not identify a source processor.");
      if(action.run){await runExtensionHook(port.signal,()=>action.run!(current));port.registry.assertRegistered(definition);}
      return {extensionId,...(action.intent?{intent:action.intent}:{}),...(current.source?{source:current.source}:{})};
    },
    async mountView(extensionId,viewId,container,configuration,update,signal,registration){
      assertOpen();const definition=port.registry.definition(extensionId),view=definition.ui?.settingsViews?.find(item=>item.id===viewId);
      if(registration!==undefined&&registration!==port.registry.registration(extensionId))throw Error("This Settings provider was replaced. Reopen its view.");
      if(!view)throw Error("This Settings view is no longer available.");
      const controller=new AbortController();let closed=false,disposer:(()=>void)|undefined;
      const close=()=>{if(closed)return;closed=true;controller.abort();signal.removeEventListener("abort",close);port.signal.removeEventListener("abort",close);unsubscribe();try{disposer?.();}catch{/* A failing custom cleanup must not break the host. */}};
      const unsubscribe=port.registry.subscribe(()=>{try{port.registry.assertRegistered(definition);}catch{close();}});
      signal.addEventListener("abort",close,{once:true});port.signal.addEventListener("abort",close,{once:true});
      if(signal.aborted||port.signal.aborted){close();return ()=>{};}
      const rendering=Promise.resolve().then(()=>{
        if(closed||controller.signal.aborted)return;
        port.registry.assertRegistered(definition);
        return view.render(container,{configuration:frozen(clone(checkedExtensionConfiguration(configuration))),signal:controller.signal,
          update:next=>{if(closed)return;port.registry.assertRegistered(definition);update(checkedExtensionConfiguration(next));}});
      });
      void rendering.then(result=>{if(typeof result==="function"){if(closed){try{result();}catch{}}else disposer=result;}},()=>{});
      try{await runExtensionHook(controller.signal,()=>rendering);return close;}
      catch(error){close();if(signal.aborted||port.signal.aborted)return ()=>{};throw error;}
    },
    processSource:async(id,source,options,registration)=>{
      assertOpen();if(registration!==undefined&&registration!==port.registry.registration(id))throw Error("This processor was replaced. Reopen its run form.");
      return port.processSource(id,source,options);
    },
  };
  return host;
}
