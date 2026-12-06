import type { ExtensionActionIntent, ExtensionConfiguration, ExtensionSettingsContribution, ExtensionUiContext, ExtensionUiItem, ExtensionSettingField } from "./extension-api";
import type { ExtensionUiController, ExtensionUiChange } from "./extension-ui";
import type { FolderRule } from "./types";
import type { PromptFilesPort } from "./prompt-files";
import type { PromptFileSelectOptions } from "./run-options-ui";

type PromptRenderer=((options:PromptFileSelectOptions)=>HTMLSelectElement|undefined)&{port?:PromptFilesPort};
type Options = {
  host:ExtensionUiController; context:ExtensionUiContext; parent:HTMLElement;
  onChange?:(id:string,configuration:ExtensionConfiguration|undefined)=>void;
  promptPort?:PromptRenderer;
  onIntent?:(intent:ExtensionActionIntent,extensionId:string,source?:string,registration?:number)=>void;
};
const clone=<T,>(value:T):T=>JSON.parse(JSON.stringify(value));
const hasLocal=(value:ExtensionConfiguration|undefined)=>!!value&&(value.enabled!==undefined||!!value.promptFile||Object.keys(value.settings??{}).length>0);
const make=<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement,tag:K,text?:string,classes?:string)=>{
  const node=parent.createEl(tag,{text}); if(classes)node.addClass(...classes.split(/\s+/)); return node;
};

/** Reusable host-rendered settings and actions for registered extensions. */
export class ExtensionUiSession {
  private readonly originals=new Map<string,ExtensionConfiguration|undefined>();
  private readonly registrations=new Map<string,number>();
  private readonly drafts=new Map<string,ExtensionConfiguration|undefined>();
  private readonly sourceOverrides=new Set<string>();
  private readonly controllers=new Map<string,AbortController>();
  private readonly viewCleanups:(()=>void)[]=[];
  private snapshotError="";
  private disposed=false;
  constructor(private readonly options:Options){
    try{for(const item of this.items()){
      this.originals.set(item.id,item.localConfiguration?clone(item.localConfiguration):undefined);
      this.registrations.set(item.id,item.registration??0);
      this.drafts.set(item.id,item.localConfiguration?clone(item.localConfiguration):undefined);
    }}catch(error){this.snapshotError=error instanceof Error?error.message:String(error);}
  }
  private items(){return this.options.host.snapshot(this.options.context).filter(item=>!!item.settings||item.actions.length>0||item.settingsViews.length>0);}
  private trackNew(items:readonly ExtensionUiItem[]){for(const item of items)if(!this.originals.has(item.id)){const local=item.localConfiguration?clone(item.localConfiguration):undefined;this.originals.set(item.id,local);this.drafts.set(item.id,local?clone(local):undefined);this.registrations.set(item.id,item.registration);}}
  settingsViewEntries(){try{return this.items().flatMap(item=>item.settingsViews.map(view=>({extensionId:item.id,...view})));}catch(error){this.snapshotError=error instanceof Error?error.message:String(error);return[];}}
  private config(item:ExtensionUiItem){
    const draft=this.drafts.get(item.id);
    if(this.options.context.view==="source-settings"){
      const local=this.sourceOverrides.has(item.id)||hasLocal(draft)?draft:undefined;
      const merged=clone(item.inheritedConfiguration);
      if(local){if(local.enabled!==undefined)merged.enabled=local.enabled;if(local.promptFile!==undefined)merged.promptFile=clone(local.promptFile);merged.settings={...(merged.settings??{}),...(local.settings??{})};}
      return merged;
    }
    if(draft&&hasLocal(draft)){const merged=clone(item.inheritedConfiguration);if(draft.enabled!==undefined)merged.enabled=draft.enabled;if(draft.promptFile!==undefined)merged.promptFile=clone(draft.promptFile);merged.settings={...(merged.settings??{}),...(draft.settings??{})};return merged;}
    return clone(item.configuration);
  }
  private sourceInherited(item:ExtensionUiItem){return this.options.context.view==="source-settings"&&!this.sourceOverrides.has(item.id)&&!hasLocal(this.drafts.get(item.id));}
  private notify(item:ExtensionUiItem,configuration:ExtensionConfiguration|undefined){if(this.disposed)return;this.drafts.set(item.id,configuration);this.options.onChange?.(item.id,configuration);}
  render():HTMLElement{
    this.unmountViews();
    const {parent}=this.options; parent.empty();
    let items:readonly ExtensionUiItem[];
    try{this.snapshotError="";items=this.items();this.trackNew(items);}catch(error){this.snapshotError=error instanceof Error?error.message:String(error);make(parent,"p",`Extension settings are unavailable: ${this.snapshotError}`,"st-extension-error");return parent;}
    if(this.snapshotError){make(parent,"p",`Extension settings are unavailable: ${this.snapshotError}`,"st-extension-error");return parent;}
    if(this.options.context.view==="details"||this.options.context.view==="source-row")return this.renderActionsOnly(parent,items);
    for(const item of items){
      if(!item.settings&&!item.actions.length)continue;
      const card=make(parent,"section",undefined,"st-extension-settings st-configuration-card");
      if(item.issue)make(card,"p",item.issue,"st-extension-error");
      const contribution=item.settings;
      if(contribution?.title)make(card,"h3",contribution.title,"st-subsection-heading");
      if(this.options.context.view==="source-settings"&&contribution){
        const inherited=this.sourceInherited(item);
        const row=make(card,"label",undefined,"st-extension-inherit st-check-row");const check=make(row,"input") as HTMLInputElement;check.type="checkbox";check.checked=inherited;
        make(row,"span","Use default settings");check.addEventListener("change",()=>{if(check.checked){this.sourceOverrides.delete(item.id);this.notify(item,undefined);}else{this.sourceOverrides.add(item.id);this.notify(item,clone(this.config(item)??{}));}this.syncSourceControls(item,card);});
      }
      if(contribution&&(contribution.enabledControl??item.kind!=="source")){
        const toggle=make(card,"label",undefined,"st-extension-enabled st-check-row"); const checkbox=make(toggle,"input") as HTMLInputElement;
        checkbox.type="checkbox"; checkbox.checked=this.config(item)?.enabled!==false;checkbox.disabled=this.sourceInherited(item);
        make(toggle,"span",`Enable ${item.name}`); checkbox.addEventListener("change",()=>this.updateEnabled(item,checkbox.checked));
      }
      const placement=this.options.context.view;
      const fields=(contribution?.fields??[]).filter(field=>!field.placements||(placement==="settings"||placement==="source-settings")&&field.placements.includes(placement));
      for(const advanced of [false,true]){
        const set=fields.filter(field=>(field.advanced===true)===advanced);
        if(!set.length)continue;
        const host=advanced?make(card,"details",undefined,"st-settings-disclosure st-extension-advanced"):card;
        if(advanced)make(host,"summary","Advanced settings");
        for(const field of set)this.renderField(host,item,field);
      }
      if(contribution?.prompt)this.renderPrompt(card,item,contribution.prompt);
      if(item.actions.length){
        const actions=make(card,"div",undefined,"st-extension-actions");
        const status=make(card,"p","","st-extension-error");status.hidden=true;status.setAttribute("role","alert");
        for(const action of item.actions){const button=make(actions,"button",action.label,"st-button st-text-button") as HTMLButtonElement;button.type="button";button.disabled=!!action.disabledReason;
          if(action.disabledReason)button.title=action.disabledReason;
          const label=action.label;
          button.addEventListener("click",()=>{if(this.options.context.view==="source-settings"&&this.collectChanges().length){status.textContent="Save source settings before opening processing actions.";status.hidden=false;return;}button.disabled=true;button.textContent="Working…";status.hidden=true;void this.options.host.invoke(item.id,action.id,this.options.context,item.registration).then(result=>{
            if(result.intent==="open-cleanup")this.dispatch("open-cleanup",item.id,item.registration);
            else if(result.intent==="open-diagrams")this.dispatch("open-diagrams",item.id,item.registration);
            else if(result.intent==="open-source-processor")this.dispatch("open-source-processor",item.id,item.registration);
          }).catch(e=>{status.textContent=e instanceof Error?e.message:String(e);status.hidden=false;}).finally(()=>{if(button.isConnected){button.textContent=label;button.disabled=!!action.disabledReason;}});});
        }
      }
    }
    return parent;
  }
  renderInto(parent:HTMLElement){this.options.parent=parent;return this.render();}
  private renderActionsOnly(parent:HTMLElement,items:readonly ExtensionUiItem[]){
    if(!items.some(item=>item.actions.length)){parent.empty();return parent;}
    const toolbar=make(parent,"div",undefined,"st-extension-action-toolbar st-document-action-buttons st-detail-action-grid");
    const status=make(parent,"p","","st-extension-error");status.hidden=true;status.setAttribute("role","alert");
    for(const item of items)for(const action of item.actions){
      const button=make(toolbar,"button",action.label,"st-button st-text-button st-extension-action") as HTMLButtonElement;button.type="button";button.disabled=!!action.disabledReason;if(action.disabledReason)button.title=action.disabledReason;
      button.addEventListener("click",()=>{button.disabled=true;const label=action.label;button.textContent="Working…";status.hidden=true;void this.options.host.invoke(item.id,action.id,this.options.context,item.registration).then(result=>{if(result.intent)this.dispatch(result.intent,item.id,item.registration);}).catch(error=>{status.textContent=error instanceof Error?error.message:String(error);status.hidden=false;}).finally(()=>{if(button.isConnected){button.textContent=label;button.disabled=!!action.disabledReason;}});});
    }
    return parent;
  }
  renderSettingsView(parent:HTMLElement,extensionId:string,viewId:string){
    parent.empty();let item:ExtensionUiItem|undefined;
    try{item=this.options.host.snapshot({view:"settings"}).find(candidate=>candidate.id===extensionId);}catch(error){make(parent,"p",`Settings are unavailable: ${error instanceof Error?error.message:String(error)}`,"st-extension-error");return;}
    const view=item?.settingsViews.find(candidate=>candidate.id===viewId);if(!item||!view){make(parent,"p","This settings view is no longer available. Reopen Settings to refresh it.","st-extension-error");return;}
    make(parent,"h2",view.title,"st-section-heading");if(view.description)make(parent,"p",view.description,"st-caption");
    const host=make(parent,"div",undefined,"st-extension-custom-view");const abort=new AbortController();this.controllers.set(`${extensionId}:${viewId}`,abort);
    void this.options.host.mountView(extensionId,viewId,host,this.config(item)??{},configuration=>this.notify(item!,clone(configuration)),abort.signal,item.registration).then(cleanup=>{if(cleanup){if(abort.signal.aborted)cleanup();else this.viewCleanups.push(cleanup);}}).catch(error=>{if(!abort.signal.aborted)make(host,"p",error instanceof Error?error.message:String(error),"st-extension-error");});
  }
  private dispatch(intent:ExtensionActionIntent,id:string,registration:number){this.options.onIntent?.(intent,id,this.options.context.source,registration);}
  private syncSourceControls(item:ExtensionUiItem,card:HTMLElement){
    const inherited=this.sourceInherited(item),configuration=this.config(item);
    for(const row of Array.from(card.querySelectorAll("[data-extension-field]")) as HTMLElement[]){
      const key=row.dataset.extensionField??"",field=item.settings?.fields?.find(candidate=>candidate.key===key);const control=row.querySelector("input,textarea,select") as HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement|null;if(!field||!control)continue;
      const value=configuration?.settings?.[key];if(field.type==="boolean")(control as HTMLInputElement).checked=value===true;
      else if(field.type==="select")(control as HTMLSelectElement).value=typeof value==="string"?value:field.options[0]?.value??"";
      else control.value=typeof value==="string"||typeof value==="number"?String(value):field.type==="number"?String(field.min??0):"";
      if(field.type==="number")(control as HTMLInputElement).setCustomValidity(value===""?"Enter a number.":"");
      control.disabled=inherited;
    }
    const enabled=card.querySelector(".st-extension-enabled input") as HTMLInputElement|null;if(enabled){enabled.checked=configuration?.enabled!==false;enabled.disabled=inherited;}
    const prompt=card.querySelector("[data-extension-prompt]") as HTMLElement|null;if(prompt){const select=prompt.querySelector("select") as HTMLSelectElement|null;if(select)select.value=inherited?"":configuration?.promptFile?.path??"";(Array.from(prompt.querySelectorAll("input,select,button")) as Array<HTMLInputElement|HTMLSelectElement|HTMLButtonElement>).forEach(control=>control.disabled=inherited||!this.options.promptPort?.port);}
  }
  private updateEnabled(item:ExtensionUiItem,value:boolean){const next=clone(this.drafts.get(item.id)??item.localConfiguration??{});next.enabled=value;this.notify(item,next);}
  private updateField(item:ExtensionUiItem,key:string,value:boolean|string|number){const next=clone(this.drafts.get(item.id)??item.localConfiguration??{});next.settings={...(next.settings??{}),[key]:value};this.notify(item,next);}
  private renderField(parent:HTMLElement,item:ExtensionUiItem,field:ExtensionSettingField){
    const value=this.config(item)?.settings?.[field.key];
    if(field.type==="boolean"){
      const row=make(parent,"label",undefined,"st-check-row st-extension-field st-extension-boolean");row.dataset.extensionField=field.key;const input=make(row,"input") as HTMLInputElement;input.type="checkbox";input.checked=typeof value==="boolean"?value:false;input.id=`st-extension-${item.id}-${field.key}-${Math.random().toString(36).slice(2)}`;input.disabled=this.sourceInherited(item);
      const label=make(row,"span",field.label);if(field.description)make(row,"small",field.description,"st-setting-description");
      input.addEventListener("change",()=>this.updateField(item,field.key,input.checked));return;
    }
    const row=make(parent,"div",undefined,"st-field st-extension-field");row.dataset.extensionField=field.key;const label=make(row,"label",field.label,"st-setting-name");
    let input:HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement;
    if(field.type==="textarea")input=make(row,"textarea") as HTMLTextAreaElement;
    else if(field.type==="select"){input=make(row,"select","","dropdown") as HTMLSelectElement;for(const option of field.options){const opt=make(input,"option",option.label) as HTMLOptionElement;opt.value=option.value;}}
    else input=make(row,"input") as HTMLInputElement;
    input.id=`st-extension-${item.id}-${field.key}-${Math.random().toString(36).slice(2)}`;label.setAttribute("for",input.id);
    if(this.sourceInherited(item))input.disabled=true;
    if(field.type==="number"){const el=input as HTMLInputElement;el.type="number";if(field.min!==undefined)el.min=String(field.min);if(field.max!==undefined)el.max=String(field.max);if(field.step!==undefined)el.step=String(field.step);el.value=value===""?"":String(typeof value==="number"?value:field.min??0);el.setCustomValidity(value===""?"Enter a number.":"");}
    else if(field.type==="text"){const el=input as HTMLInputElement;el.type="text";el.value=typeof value==="string"?value:"";if(field.placeholder)el.placeholder=field.placeholder;if(field.maxLength)el.maxLength=field.maxLength;}
    else if(field.type==="textarea"){const area=input as HTMLTextAreaElement;area.value=typeof value==="string"?value:"";if(field.placeholder)area.placeholder=field.placeholder;if(field.maxLength)area.maxLength=field.maxLength;}
    else if(field.type==="select")input.value=typeof value==="string"?value:field.options[0]?.value??"";
    if(field.description)make(row,"small",field.description,"st-setting-description");
    const update=()=>{if(field.type==="number"&&input.value.trim()===""){(input as HTMLInputElement).setCustomValidity("Enter a number.");this.updateField(item,field.key,"");return;}if(field.type==="number")(input as HTMLInputElement).setCustomValidity("");const raw=field.type==="number"?Number(input.value):input.value;this.updateField(item,field.key,raw);};
    input.addEventListener(field.type==="text"||field.type==="textarea"?"input":"change",update);
  }
  private renderPrompt(parent:HTMLElement,item:ExtensionUiItem,prompt:NonNullable<ExtensionSettingsContribution["prompt"]>){
    const value=this.options.context.view==="source-settings"?this.drafts.get(item.id)?.promptFile:this.config(item)?.promptFile;
    if(!this.options.promptPort){const note=make(parent,"p",value?.path??"Use the inherited prompt", "st-caption");note.setAttribute("aria-label",prompt.label??"Prompt note");return;}
    const row=make(parent,"div",undefined,"st-run-options-prompt st-extension-prompt");
    row.dataset.extensionPrompt="true";
    const picker=this.options.promptPort({container:row,scope:prompt.scope??"recognition",port:this.options.promptPort.port,value,emptyLabel:this.options.context.view==="source-settings"?"Use default prompt":"No default prompt",label:prompt.label??"Prompt note",onChange:ref=>{const next=clone(this.drafts.get(item.id)??item.localConfiguration??{});if(ref)next.promptFile=ref;else delete next.promptFile;this.notify(item,next);}});
    if(picker){const disabled=!this.options.promptPort.port||this.sourceInherited(item);(Array.from(row.querySelectorAll("input,select,button")) as Array<HTMLInputElement|HTMLSelectElement|HTMLButtonElement>).forEach(control=>control.disabled=disabled);}
  }
  collectChanges():ExtensionUiChange[]{const changes:ExtensionUiChange[]=[];for(const [id,value] of this.drafts){if(JSON.stringify(value)!==JSON.stringify(this.originals.get(id)))changes.push({id,configuration:value?clone(value):undefined,expected:this.originals.get(id)??null,registration:this.registrations.get(id)});}return changes;}
  changes(){return this.collectChanges();}
  stage(targetRule?:FolderRule){if(this.options.parent.querySelector(":invalid"))throw new Error("Enter a valid value in the extension settings before saving.");const changes=this.collectChanges();return changes.length?this.options.host.stage(changes,this.options.context,targetRule):()=>{};}
  reset(){this.sourceOverrides.clear();for(const [id,value] of this.originals)this.drafts.set(id,value?clone(value):undefined);}
  unmountViews(){for(const c of this.controllers.values())c.abort();this.controllers.clear();for(const cleanup of this.viewCleanups.splice(0))try{cleanup();}catch{}}
  dispose(){if(this.disposed)return;this.disposed=true;this.unmountViews();}
}
