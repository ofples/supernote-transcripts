import type { ExtensionConfiguration, ExtensionSettingField, ExtensionUiContributions, ExtensionSettingsContribution, ExtensionUiAction, ExtensionSettingsView } from "./extension-api";

const record=(value:unknown):value is Record<string,any>=>!!value&&typeof value==="object"&&!Array.isArray(value);
const label=(value:unknown,max=160)=>typeof value==="string"&&!!value.trim()&&value.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const id=(value:unknown)=>typeof value==="string"&&/^[a-z][a-z0-9-]{0,79}$/.test(value);
const fieldKey=(value:unknown)=>typeof value==="string"&&/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(value)&&!["__proto__","constructor","prototype"].includes(value);
const list=(value:unknown,allowed:string[],min=1,max=allowed.length):value is string[]=>Array.isArray(value)&&value.length>=min&&value.length<=max&&
  new Set(value).size===value.length&&value.every(item=>allowed.includes(item));
const order=(value:unknown)=>value===undefined||Number.isInteger(value)&&Math.abs(value as number)<=10000;
function freeze<T>(value:T):T{
  if(value&&typeof value==="object"){Object.freeze(value);for(const child of Object.values(value))freeze(child);}return value;
}
export function checkedUiContributions(value:unknown):ExtensionUiContributions {
  if(!record(value)||Object.keys(value).some(key=>!["settings","actions","settingsViews"].includes(key)))throw Error("Invalid extension UI contributions.");
  const out:ExtensionUiContributions={};
  if(value.settings!==undefined){
    const settings=value.settings;
    if(!record(settings)||!list(settings.placements,["settings","source-settings"])||!order(settings.order)||
      settings.title!==undefined&&!label(settings.title)||settings.enabledControl!==undefined&&typeof settings.enabledControl!=="boolean"||
      settings.fields!==undefined&&(!Array.isArray(settings.fields)||settings.fields.length>24)||
      settings.prompt!==undefined&&(!record(settings.prompt)||settings.prompt.label!==undefined&&!label(settings.prompt.label)||
        settings.prompt.scope!==undefined&&!["recognition","cleanup","diagram","digest"].includes(settings.prompt.scope)))throw Error("Invalid extension settings contribution.");
    const keys=new Set<string>();
    const fields=(settings.fields??[]).map((field:any)=>{
      if(!record(field)||!fieldKey(field.key)||keys.has(field.key)||!label(field.label)||field.description!==undefined&&!label(field.description,2000)||
        field.advanced!==undefined&&typeof field.advanced!=="boolean"||field.placements!==undefined&&!list(field.placements,["settings","source-settings"])||
        !["boolean","text","textarea","number","select"].includes(field.type))throw Error("Invalid extension settings field.");
      keys.add(field.key);
      if(["text","textarea"].includes(field.type)&&(field.maxLength!==undefined&&(!Number.isInteger(field.maxLength)||field.maxLength<1||field.maxLength>20000)||field.placeholder!==undefined&&!label(field.placeholder,500)))throw Error("Invalid extension text field.");
      if(field.type==="number"&&([field.min,field.max].some(v=>v!==undefined&&(typeof v!=="number"||!Number.isFinite(v)))||
        field.step!==undefined&&(typeof field.step!=="number"||!Number.isFinite(field.step)||field.step<=0)||field.min!==undefined&&field.max!==undefined&&field.min>field.max))throw Error("Invalid extension number field.");
      if(field.type==="select"&&(!Array.isArray(field.options)||!field.options.length||field.options.length>50||field.options.some((op:any)=>!record(op)||typeof op.value!=="string"||op.value.length>200||!label(op.label))||
        new Set(field.options.map((op:any)=>op.value)).size!==field.options.length))throw Error("Invalid extension select field.");
      const base={key:field.key,label:field.label,...(field.description?{description:field.description}:{}),
        ...(field.advanced!==undefined?{advanced:field.advanced}:{}),...(field.placements?{placements:[...field.placements]}:{})};
      if(field.type==="boolean")return {...base,type:"boolean"} as ExtensionSettingField;
      if(field.type==="number")return {...base,type:"number",...(field.min!==undefined?{min:field.min}:{}),...(field.max!==undefined?{max:field.max}:{}),...(field.step!==undefined?{step:field.step}:{})} as ExtensionSettingField;
      if(field.type==="select")return {...base,type:"select",options:field.options.map((op:any)=>({value:op.value,label:op.label}))} as ExtensionSettingField;
      return {...base,type:field.type,...(field.placeholder?{placeholder:field.placeholder}:{}),...(field.maxLength!==undefined?{maxLength:field.maxLength}:{})} as ExtensionSettingField;
    });
    out.settings={placements:[...settings.placements],fields,...(settings.title?{title:settings.title}:{}),
      ...(settings.order!==undefined?{order:settings.order}:{}),...(settings.enabledControl!==undefined?{enabledControl:settings.enabledControl}:{}),
      ...(settings.prompt?{prompt:{label:settings.prompt.label,scope:settings.prompt.scope}}:{})} as ExtensionSettingsContribution;
  }
  if(value.actions!==undefined){
    if(!Array.isArray(value.actions)||value.actions.length>12)throw Error("Invalid extension action contributions.");
    const ids=new Set<string>();
    out.actions=value.actions.map((action:any)=>{
      if(!record(action)||!id(action.id)||ids.has(action.id)||!label(action.label,60)||/[\r\n\t]/.test(action.label)||!list(action.placements,["source-settings","details","source-row"])||!order(action.order)||
        action.icon!==undefined&&(!id(action.icon))||action.requires!==undefined&&!list(action.requires,["file","transcript","complete","idle","ai"],0)||
        action.available!==undefined&&typeof action.available!=="function"||action.run!==undefined&&typeof action.run!=="function"||
        action.intent!==undefined&&!["open-cleanup","open-diagrams","open-source-processor"].includes(action.intent)||
        Number(typeof action.run==="function")+Number(action.intent!==undefined)!==1)throw Error("Invalid extension action contribution.");
      ids.add(action.id);return {id:action.id,label:action.label,placements:[...action.placements],...(action.icon?{icon:action.icon}:{}),
        ...(action.order!==undefined?{order:action.order}:{}),...(action.requires?{requires:[...action.requires]}:{}),
        ...(action.intent?{intent:action.intent}:{}),...(action.run?{run:action.run}:{}),...(action.available?{available:action.available}:{})} as ExtensionUiAction;
    });
  }
  if(value.settingsViews!==undefined){
    if(!Array.isArray(value.settingsViews)||value.settingsViews.length>6)throw Error("Invalid extension settings views.");
    const ids=new Set<string>();
    out.settingsViews=value.settingsViews.map((view:any)=>{
      if(!record(view)||!id(view.id)||ids.has(view.id)||!label(view.title,80)||view.description!==undefined&&!label(view.description,2000)||typeof view.render!=="function")throw Error("Invalid custom settings view.");
      ids.add(view.id);return {id:view.id,title:view.title,render:view.render,...(view.description?{description:view.description}:{})} as ExtensionSettingsView;
    });
  }
  return freeze(out);
}
export function validateUiFieldValues(fields:readonly ExtensionSettingField[]|undefined,configuration:ExtensionConfiguration){
  for(const field of fields??[]){
    const value=configuration.settings?.[field.key];if(value===undefined)continue;
    const fail=()=>{throw Error(`Choose a valid value for ${field.label}.`);};
    if(field.type==="boolean"&&typeof value!=="boolean")fail();
    if((field.type==="text"||field.type==="textarea")&&(typeof value!=="string"||value.length>(field.maxLength??20000)))fail();
    if(field.type==="number"&&(typeof value!=="number"||!Number.isFinite(value)||field.min!==undefined&&value<field.min||field.max!==undefined&&value>field.max))fail();
    if(field.type==="number"&&typeof value==="number"&&field.step!==undefined){const steps=(value-(field.min??0))/field.step;if(Math.abs(steps-Math.round(steps))>1e-8)fail();}
    if(field.type==="select"&&(typeof value!=="string"||!field.options.some(op=>op.value===value)))fail();
  }
}
