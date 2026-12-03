import type { PageProcessingContext, PageProcessorExtension } from "./extension-api";
import { checkedProcessorImage, checkedProcessorText, runExtensionHook, type ResolvedProcessor } from "./extensions";

function assertReady(processor:ResolvedProcessor<PageProcessorExtension>,signal:AbortSignal){
  if(signal.aborted)throw Error("Page processing was cancelled.");
  processor.assertCurrent();
}
export async function preparePage(processors:ResolvedProcessor<PageProcessorExtension>[],input:Omit<PageProcessingContext,"settings"|"prompt">){
  let image=input.image;const instructions:string[]=[];
  for(const processor of processors){
    assertReady(processor,input.signal);
    const context=Object.freeze({...input,image,settings:processor.settings,...(processor.prompt!==undefined?{prompt:processor.prompt}:{})});
    const result=await runExtensionHook(input.signal,()=>processor.definition.prepare?.(context));
    assertReady(processor,input.signal);
    if(result!==undefined){
      if(!result||typeof result!=="object"||Object.keys(result).some(key=>!["image","instructions"].includes(key)))throw Error(`Page processor ${processor.definition.name} returned an invalid preparation.`);
      if(result.image!==undefined)image=checkedProcessorImage(result.image);
      if(result.instructions!==undefined){
        const text=checkedProcessorText(result.instructions,20000);
        if(text.trim())instructions.push(`PAGE ${input.page.number} · ${processor.definition.name}:\n${text}`);
      }
    }
    // A prompt-only extension need not echo its prompt body in prepare().
    if(processor.prompt&&!result?.instructions?.includes(processor.prompt))instructions.push(`PAGE ${input.page.number} · ${processor.definition.name} prompt:\n${processor.prompt}`);
  }
  return {image,instructions:instructions.join("\n\n")};
}
export async function processPage(processors:ResolvedProcessor<PageProcessorExtension>[],input:Omit<PageProcessingContext,"settings"|"prompt">,text:string,variant:"recognized"|"reconciled"){
  for(const processor of processors){
    assertReady(processor,input.signal);
    if(processor.definition.process){
      const before=text;
      text=checkedProcessorText(await runExtensionHook(input.signal,()=>processor.definition.process!(Object.freeze({...input,text,variant,settings:processor.settings,...(processor.prompt!==undefined?{prompt:processor.prompt}:{})}))));
      assertReady(processor,input.signal);
      // A typesetting hook cannot move or lose protected manual text tokens.
      const tokens=(value:string)=>value.match(/\[\[\[SUPERNOTE_MANUAL_SECTION_[^\]]+\]\]\]/g)??[];
      if(JSON.stringify(tokens(before))!==JSON.stringify(tokens(text)))throw Error(`Page processor ${processor.definition.name} changed protected manual text markers.`);
    }
  }
  return text;
}
