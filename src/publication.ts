import { sharedHash, SHARED_ROOT, type SharedIO } from "./shared";
import type { PageDescriptor, NotebookState, PromptFileProvenance } from "./types";
import { validPromptFileProvenance, validTranscriptDiagram } from "./prompt-diagram-contracts.mjs";

const HASH=/^[a-f0-9]{64}$/;
const HEADER="<!-- supernote-publication-v2 -->\n";
type Inventory={id:string;fingerprint:string}[];
type PublishedResult={id:string;fingerprint:string;textHash:string;recipe:string};
type PresentationCleanup={updatedAt:string;inputHash:string;outputHash:string;model:string;quality:"careful";provider:"api"|"subscription";basePages:PageDescriptor[];stale?:boolean;promptFile?:PromptFileProvenance};
type CleanedPage={fingerprint:string;baseText:string;text:string};
export interface ReceiptPresentation { cleanedPages:Record<string,CleanedPage>; cleanup?:PresentationCleanup;
  editedPages?:NotebookState["editedPages"]; editConflicts?:NotebookState["editConflicts"];
  /** Presentation-only diagram choices keyed by `${pageId}/${diagramId}`. */
  diagramOverrides?:Record<string,import("./types").TranscriptDiagram> }
export interface Receipt {
  version:2;
  notebookId:string;
  textHash:string;
  pages:Inventory;
  /** Only results actually displayed in this output; awaiting pages are absent. */
  results:PublishedResult[];
  createdAt:number;
  supersedes:string[];
  presentation?:ReceiptPresentation;
  recordId:string;
  /** Concurrent received publications with no known causal ordering. */
  candidates?:Receipt[];
}
function inventory(pages:Inventory):Inventory {
  if(!Array.isArray(pages)||pages.some(p=>!p||typeof p.id!=="string"||!p.id||typeof p.fingerprint!=="string"||!p.fingerprint)||new Set(pages.map(p=>p.id)).size!==pages.length)
    throw Error("Invalid publication page inventory.");
  return pages.map(({id,fingerprint})=>({id,fingerprint}));
}
function cleanInventory(pages:unknown):PageDescriptor[] {
  if(!Array.isArray(pages)||pages.length>20000||pages.some((p,i)=>!p||typeof p.id!=="string"||!p.id||p.id.length>256||/[\\/\u0000-\u001f]/.test(p.id)||typeof p.fingerprint!=="string"||!HASH.test(p.fingerprint)||p.number!==i+1)||new Set(pages.map((p:any)=>p.id)).size!==pages.length)
    throw Error("Invalid publication presentation inventory.");
  return pages.map(({id,number,fingerprint}:any)=>({id,number,fingerprint}));
}
function presentation(value:unknown, pages:Inventory):ReceiptPresentation {
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid publication presentation.");
  const v=value as any;
  if(!v.cleanedPages||typeof v.cleanedPages!=="object"||Array.isArray(v.cleanedPages))throw Error("Invalid publication presentation.");
  const current=new Map(pages.map(p=>[p.id,p.fingerprint]));
  const cleanedPages:Record<string,CleanedPage>={};
  for(const [id,p] of Object.entries(v.cleanedPages) as [string,any][]) {
    if(["__proto__","prototype","constructor"].includes(id)||!current.has(id)||!p||typeof p!=="object"||Array.isArray(p)||p.fingerprint!==current.get(id)||typeof p.baseText!=="string"||!p.baseText.trim()||p.baseText.length>1_000_000||typeof p.text!=="string"||!p.text.trim()||p.text.length>1_000_000)
      throw Error("Invalid cleaned page presentation.");
    cleanedPages[id]={fingerprint:p.fingerprint,baseText:p.baseText,text:p.text};
  }
  const result:ReceiptPresentation={cleanedPages};
  if(v.cleanup!==undefined){
  const c=v.cleanup;
  if(!c||typeof c!=="object"||Array.isArray(c))throw Error("Invalid document cleanup presentation.");
  if(typeof c.updatedAt!=="string"||!Number.isFinite(Date.parse(c.updatedAt))||typeof c.inputHash!=="string"||!HASH.test(c.inputHash)||typeof c.outputHash!=="string"||!HASH.test(c.outputHash)||typeof c.model!=="string"||!c.model.trim()||c.model.length>200||/[\u0000-\u001f]/.test(c.model)||c.quality!=="careful"||!["api","subscription"].includes(c.provider)||!Array.isArray(c.basePages)||c.basePages.length>20000||(c.stale!==undefined&&typeof c.stale!=="boolean")||(c.promptFile!==undefined&&!validPromptFileProvenance(c.promptFile)))throw Error("Invalid document cleanup presentation.");
  const cleanup:PresentationCleanup={updatedAt:c.updatedAt,inputHash:c.inputHash,outputHash:c.outputHash,model:c.model,quality:"careful",provider:c.provider,basePages:cleanInventory(c.basePages)};
  if(c.stale!==undefined)cleanup.stale=c.stale;
  if(c.promptFile!==undefined)cleanup.promptFile=c.promptFile;
  result.cleanup=cleanup;
  }
  for(const field of ["editedPages","editConflicts"] as const){
    if(v[field]===undefined)continue;
    if(!v[field]||typeof v[field]!=="object"||Array.isArray(v[field]))throw Error("Invalid page edit presentation.");
    const values:Record<string,any>={};
    for(const [id,p] of Object.entries(v[field]) as [string,any][]){
      if(["__proto__","prototype","constructor"].includes(id)||!current.has(id)||!p||typeof p!=="object"||Array.isArray(p)||
        typeof p.fingerprint!=="string"||!p.fingerprint||typeof p.baseText!=="string"||p.baseText.length>1_000_000)
        throw Error("Invalid page edit presentation.");
      if(field==="editedPages"){
        if(typeof p.text!=="string"||p.text.length>1_000_000)throw Error("Invalid edited page text.");
        values[id]={fingerprint:p.fingerprint,baseText:p.baseText,text:p.text};
      }else{
        if(p.fingerprint!==current.get(id)||!Number.isSafeInteger(p.number)||p.number<1||
          [p.editedText,p.recognizedText].some(t=>typeof t!=="string"||t.length>1_000_000)||
          typeof p.reason!=="string"||!p.reason.trim()||p.reason.length>4000||
          (p.proposedText!==undefined&&(typeof p.proposedText!=="string"||p.proposedText.length>1_000_000)))throw Error("Invalid page reconciliation conflict.");
        values[id]={fingerprint:p.fingerprint,number:p.number,baseText:p.baseText,editedText:p.editedText,
          recognizedText:p.recognizedText,reason:p.reason,...(p.proposedText===undefined?{}:{proposedText:p.proposedText})};
      }
    }
    result[field]=values;
  }
  if(v.diagramOverrides!==undefined){
    const overrides=v.diagramOverrides;
    if(!overrides||typeof overrides!=="object"||Array.isArray(overrides)||Object.keys(overrides).length>10000)
      throw Error("Invalid diagram presentation overrides.");
    const values:Record<string,import("./types").TranscriptDiagram>={};
    for(const [key,value] of Object.entries(overrides) as [string,import("./types").TranscriptDiagram][]){
      if(["__proto__","prototype","constructor"].includes(key)||!validTranscriptDiagram(value)||
        key!==`${value.pageId}/${value.id}`||current.get(value.pageId)!==value.fingerprint)
        throw Error("Invalid diagram presentation override.");
      values[key]=value;
    }
    result.diagramOverrides=values;
  }
  return result;
}
function payload(r:Omit<Receipt,"recordId">){
  const base={version:2,notebookId:r.notebookId,textHash:r.textHash,pages:r.pages,results:r.results,createdAt:r.createdAt,supersedes:r.supersedes};
  return r.presentation===undefined?base:{...base,presentation:r.presentation};
}
const envelope=(r:Receipt)=>HEADER+JSON.stringify({...payload(r),recordId:r.recordId})+"\n";
const lexical=(a:string,b:string)=>a<b?-1:a>b?1:0;
function same(a:Inventory,b:Inventory){return a.length===b.length&&a.every((p,i)=>p.id===b[i].id&&p.fingerprint===b[i].fingerprint);}

export class PublicationReceipts {
  private now:()=>number;
  private sharedRoot:string;
  constructor(private io:SharedIO,sharedRootOrNow:string|(()=>number)=SHARED_ROOT,now:()=>number=Date.now){
    this.sharedRoot=typeof sharedRootOrNow==="string"?sharedRootOrNow:SHARED_ROOT;
    this.now=typeof sharedRootOrNow==="function"?sharedRootOrNow:now;
  }
  private folder(id:string,h:string){
    if(!HASH.test(id)||!HASH.test(h))throw Error("Invalid publication identity.");
    return `${this.sharedRoot}/${id}/publications/${h}`;
  }
  private async received(id:string,h:string):Promise<{tips:Receipt[];invalid:boolean}>{
    const folder=this.folder(id,h);
    if(!await this.io.exists(folder))return {tips:[],invalid:false};
    const {files}=await this.io.list(folder);
    const records=new Map<string,Receipt>();let invalid=false;
    for(const path of files.sort(lexical)){
      if(!path.startsWith(folder+"/")||path.slice(folder.length+1).includes("/")||!path.endsWith(".md"))continue;
      try{
        const raw=await this.io.read(path);
        if(!raw.startsWith(HEADER))throw Error("Malformed publication envelope.");
        const r=JSON.parse(raw.slice(HEADER.length));
        if(!r||r.version!==2||r.notebookId!==id||r.textHash!==h||!HASH.test(r.recordId)||
          !Number.isSafeInteger(r.createdAt)||r.createdAt<0||!Array.isArray(r.supersedes)||
          r.supersedes.some((id:unknown)=>typeof id!=="string"||!HASH.test(id))||
          new Set(r.supersedes).size!==r.supersedes.length||r.supersedes.includes(r.recordId))throw Error("Invalid publication record.");
        r.pages=inventory(r.pages);
        if(!Array.isArray(r.results)||r.results.some((p:any)=>!p||typeof p.id!=="string"||!p.id||
          typeof p.fingerprint!=="string"||!p.fingerprint||!HASH.test(p.textHash)||!HASH.test(p.recipe)||
          !r.pages.some((page:any)=>page.id===p.id))||new Set(r.results.map((p:any)=>p.id)).size!==r.results.length)
          throw Error("Invalid publication result provenance.");
        r.results=r.results.map(({id,fingerprint,textHash,recipe}:PublishedResult)=>({id,fingerprint,textHash,recipe}));
        if(r.presentation!==undefined)r.presentation=presentation(r.presentation,r.pages);
        if(await sharedHash(JSON.stringify(payload(r)))!==r.recordId||!path.slice(path.lastIndexOf("/")+1).startsWith(r.recordId))
          throw Error("Publication metadata integrity failed.");
        records.set(r.recordId,{...payload(r),version:2,recordId:r.recordId});
      }catch{invalid=true;}
    }
    const superseded=new Set([...records.values()].flatMap(r=>r.supersedes));
    const tips=[...records.values()].filter(r=>!superseded.has(r.recordId)).sort((a,b)=>lexical(a.recordId,b.recordId));
    if(records.size&&!tips.length)invalid=true;
    return {tips,invalid};
  }
  async save(id:string,text:string,pages:PageDescriptor[],localResults?:NotebookState["pages"],presentationOverlay?:ReceiptPresentation):Promise<void>{
    const h=await sharedHash(text),ordered=inventory(pages),folder=this.folder(id,h);
    const results:PublishedResult[]=[];
    for(const page of ordered){
      const result=localResults?.[page.id];if(!result)continue;
      if(typeof result.text!=="string"||typeof result.fingerprint!=="string"||!result.fingerprint||!HASH.test(result.recipe))
        throw Error("Invalid publication result provenance.");
      results.push({id:page.id,fingerprint:result.fingerprint,textHash:await sharedHash(result.text),recipe:result.recipe});
    }
    const overlay=presentationOverlay===undefined?undefined:presentation(presentationOverlay,ordered);
    const {tips,invalid}=await this.received(id,h);
    if(invalid)throw Error("Shared publication metadata is damaged. Previous receipts are retained.");
    if(tips.length===1&&same(tips[0].pages,ordered)&&JSON.stringify(tips[0].results)===JSON.stringify(results)&&JSON.stringify(tips[0].presentation)===JSON.stringify(overlay))return;
    const createdAt=this.now();
    if(!Number.isSafeInteger(createdAt)||createdAt<0)throw Error("Invalid publication timestamp.");
    const p={version:2 as const,notebookId:id,textHash:h,pages:ordered,results,createdAt,supersedes:tips.map(r=>r.recordId).sort(lexical),...(overlay===undefined?{}:{presentation:overlay})};
    const recordId=await sharedHash(JSON.stringify(payload(p))),r:Receipt={...p,recordId},path=`${folder}/${recordId}.md`,body=envelope(r);
    const parts=folder.split("/");
    for(let n=1;n<=parts.length;n++){
      const dir=parts.slice(0,n).join("/");
      if(!await this.io.exists(dir))try{await this.io.mkdir(dir);}catch(e){if(!await this.io.exists(dir))throw e;}
    }
    try{await this.io.create(path,body);}catch(error){if(!await this.io.exists(path)||await this.io.read(path)!==body)throw error;}
  }
  async find(id:string,text:string):Promise<Receipt|undefined>{
    const {tips,invalid}=await this.received(id,await sharedHash(text));
    if(invalid||!tips.length)return;
    return tips.length===1?tips[0]:{...tips[0],candidates:tips};
  }
  /** Recovery can validate the owned pre-edit publication without possessing
   * its old Markdown. Damaged evidence must not become a missing receipt. */
  async findHash(id:string,textHash:string):Promise<Receipt|undefined>{
    const {tips,invalid}=await this.received(id,textHash);
    if(invalid)throw Error("Shared publication receipt is damaged. Recovery stopped.");
    if(!tips.length)return;
    return tips.length===1?tips[0]:{...tips[0],candidates:tips};
  }
}
/** Accept a complete observed inventory, including its order. Every concurrent
 * received tip must be compatible; clock timestamps cannot determine freshness.
 */
export function canAdvancePublication(receipt:Pick<Receipt,"pages"|"candidates">,current:PageDescriptor[],before:PageDescriptor[]):boolean{
  const candidates=receipt.candidates??[receipt];
  return candidates.length>0&&candidates.every(r=>same(r.pages,current)||same(r.pages,before));
}
/** An output may arrive before its immutable page results. Do not replace its
 * finished text with locally missing/stale text. New local replacements for a
 * stale displayed result are allowed once source inventory ownership is checked.
 */
export async function canAdoptPublication(receipt:Receipt,current:PageDescriptor[],local:NotebookState["pages"]):Promise<boolean>{
  const desired=new Map(current.map(p=>[p.id,p.fingerprint]));
  const hashes=new Map<string,Promise<string>>();
  for(const candidate of receipt.candidates??[receipt]){
    for(const result of candidate.results){
      // canAdvancePublication must separately validate a locally known deletion.
      if(!desired.has(result.id))continue;
      const known=local[result.id];if(!known)return false;
      if(known.fingerprint===desired.get(result.id)&&result.fingerprint!==desired.get(result.id))continue;
      if(known.fingerprint!==result.fingerprint||known.recipe!==result.recipe)return false;
      if(!hashes.has(result.id))hashes.set(result.id,sharedHash(known.text));
      if(await hashes.get(result.id)!==result.textHash)return false;
    }
  }
  return true;
}
